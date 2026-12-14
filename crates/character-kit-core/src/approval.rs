//! Synchronous/async explicit user-approval gate backed by one-shot prompt tickets.
//!
//! Separates native prompt state from any webview or UI framework so privileged operations always
//! wait for an explicit `true` confirmation and clean up pending payloads on cancel or close.

use std::{
    collections::HashMap,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use serde::Serialize;
use tokio::sync::oneshot;

use crate::bundle::{constant_time_eq, sha256_hex};

/// One pending approval prompt label (`approve-<n>`) plus its one-shot decision receiver.
pub struct ApprovalTicket {
    pub label: String,
    pub receiver: oneshot::Receiver<bool>,
}

/// Web-safe approval view returned by `approve_ready`: pairs payload text with its SHA-256 digest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ApprovalView {
    pub payload: String,
    pub digest: String,
}

struct PendingPrompt {
    payload: String,
    digest: String,
    tx: oneshot::Sender<bool>,
}

/// Coordinates concurrent native approval dialogs without tying core logic to a windowing toolkit.
#[derive(Default)]
pub struct ApprovalGate {
    next_id: AtomicU64,
    pending: Mutex<HashMap<String, PendingPrompt>>,
}

impl ApprovalGate {
    /// Creates an empty [`ApprovalGate`] with no pending prompts.
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a new approval prompt and returns its unique label and one-shot receiver.
    pub fn open(&self, payload: String) -> ApprovalTicket {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst).wrapping_add(1);
        let label = format!("approve-{id}");
        let (tx, rx) = oneshot::channel();
        let digest = sha256_hex(payload.as_bytes());
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(label.clone(), PendingPrompt { payload, digest, tx });
        ApprovalTicket { label, receiver: rx }
    }

    /// Returns the stored display payload for `label` while the prompt remains pending.
    pub fn payload(&self, label: &str) -> Option<String> {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).get(label).map(|p| p.payload.clone())
    }

    /// Returns both payload text and SHA-256 digest for `label` while the prompt remains pending.
    pub fn view(&self, label: &str) -> Option<ApprovalView> {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(label)
            .map(|p| ApprovalView { payload: p.payload.clone(), digest: p.digest.clone() })
    }

    /// Records `approved` only after verifying `digest` when `approved == true`.
    /// Cancelling (`approved == false`) always resolves immediately regardless of digest.
    pub fn answer_with_digest(&self, label: &str, approved: bool, digest: &str) -> bool {
        let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        if !approved {
            if let Some(entry) = guard.remove(label) {
                let _ = entry.tx.send(false);
                return true;
            }
            return false;
        }
        let matches = guard.get(label).is_some_and(|entry| constant_time_eq(&entry.digest, digest));
        if !matches {
            return false;
        }
        if let Some(entry) = guard.remove(label) {
            let _ = entry.tx.send(true);
            true
        } else {
            false
        }
    }

    /// Records the user's `approved` decision, clears state, and returns `true` if one was pending.
    pub fn answer(&self, label: &str, approved: bool) -> bool {
        if let Some(entry) = self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(label) {
            let _ = entry.tx.send(approved);
            true
        } else {
            false
        }
    }

    /// Cancels a pending prompt (for example when a dialog closes), delivering `false`.
    pub fn cancel(&self, label: &str) {
        let _ = self.answer(label, false);
    }

    /// Returns how many approval prompts are currently awaiting a user decision.
    pub fn pending_count(&self) -> usize {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

#[cfg(test)]
mod tests {
    use std::future::Future;

    use super::*;

    fn run<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(future)
    }

    #[test]
    fn approval_gate_handles_approve_deny_cancel_double_answer_and_concurrency() {
        run(async {
            let gate = ApprovalGate::new();

            let t1 = gate.open(String::from("Deploy site-alpha?"));
            let t2 = gate.open(String::from("Deploy site-beta?"));
            assert_eq!(gate.pending_count(), 2);
            assert_ne!(t1.label, t2.label);
            assert_eq!(gate.payload(&t1.label).as_deref(), Some("Deploy site-alpha?"));

            assert!(gate.answer(&t1.label, true));
            assert!(!gate.answer(&t1.label, false));
            assert!(gate.payload(&t1.label).is_none());
            assert!(t1.receiver.await.unwrap());
            assert_eq!(gate.pending_count(), 1);

            gate.cancel(&t2.label);
            assert_eq!(gate.pending_count(), 0);
            assert!(gate.payload(&t2.label).is_none());
            assert!(!t2.receiver.await.unwrap());

            let t3 = gate.open(String::from("Decline test"));
            assert!(gate.answer(&t3.label, false));
            assert!(!t3.receiver.await.unwrap());

            let t4 = gate.open(String::from("Publish worker"));
            let view = gate.view(&t4.label).unwrap();
            assert_eq!(view.payload, "Publish worker");
            assert!(!gate.answer_with_digest(&t4.label, true, "0000"));
            assert_eq!(gate.pending_count(), 1);
            assert!(gate.answer_with_digest(&t4.label, true, &view.digest));
            assert!(t4.receiver.await.unwrap());

            let t5 = gate.open(String::from("Cancel ignores digest"));
            assert!(gate.answer_with_digest(&t5.label, false, ""));
            assert!(!t5.receiver.await.unwrap());
        });
    }
}
