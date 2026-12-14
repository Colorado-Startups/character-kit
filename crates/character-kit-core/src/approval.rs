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

use tokio::sync::oneshot;

/// One pending approval prompt label (`approve-<n>`) plus its one-shot decision receiver.
pub struct ApprovalTicket {
    pub label: String,
    pub receiver: oneshot::Receiver<bool>,
}

/// Coordinates concurrent native approval dialogs without tying core logic to a windowing toolkit.
#[derive(Default)]
pub struct ApprovalGate {
    next_id: AtomicU64,
    pending_approve: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    pending_payload: Mutex<HashMap<String, String>>,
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
        self.pending_payload
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(label.clone(), payload);
        self.pending_approve.lock().unwrap_or_else(|e| e.into_inner()).insert(label.clone(), tx);
        ApprovalTicket { label, receiver: rx }
    }

    /// Returns the stored display payload for `label` while the prompt remains pending.
    pub fn payload(&self, label: &str) -> Option<String> {
        self.pending_payload.lock().unwrap_or_else(|e| e.into_inner()).get(label).cloned()
    }

    /// Records the user's `approved` decision, clears state, and returns `true` if one was pending.
    pub fn answer(&self, label: &str, approved: bool) -> bool {
        self.pending_payload.lock().unwrap_or_else(|e| e.into_inner()).remove(label);
        if let Some(tx) =
            self.pending_approve.lock().unwrap_or_else(|e| e.into_inner()).remove(label)
        {
            let _ = tx.send(approved);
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
        self.pending_approve.lock().unwrap_or_else(|e| e.into_inner()).len()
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
        });
    }
}
