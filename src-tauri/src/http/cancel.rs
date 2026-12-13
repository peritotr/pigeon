use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use tokio_util::sync::CancellationToken;

/// Handle returned by [`CancellationMap::register`].
pub struct Registration {
    pub token: CancellationToken,
    generation: u64,
}

/// Tracks in-flight requests so they can be cancelled by id.
#[derive(Default)]
pub struct CancellationMap {
    inner: Mutex<HashMap<String, (u64, CancellationToken)>>,
    next_generation: AtomicU64,
}

impl CancellationMap {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, (u64, CancellationToken)>> {
        // A poisoned lock only means another thread panicked mid-update; the map is still usable.
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Registers a request. A previous request with the same id is cancelled.
    pub fn register(&self, request_id: &str) -> Registration {
        let generation = self.next_generation.fetch_add(1, Ordering::Relaxed);
        let token = CancellationToken::new();
        if let Some((_, previous)) = self.lock().insert(request_id.to_owned(), (generation, token.clone())) {
            previous.cancel();
        }
        Registration { token, generation }
    }

    /// Cancels the request; returns whether it was still running.
    pub fn cancel(&self, request_id: &str) -> bool {
        match self.lock().remove(request_id) {
            Some((_, token)) => {
                token.cancel();
                true
            }
            None => false,
        }
    }

    /// Removes the entry, unless a newer request has since reused the same id.
    pub fn finish(&self, request_id: &str, registration: &Registration) {
        let mut map = self.lock();
        if map.get(request_id).is_some_and(|(g, _)| *g == registration.generation) {
            map.remove(request_id);
        }
    }

    pub fn len(&self) -> usize {
        self.lock().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_marks_token_and_removes_entry() {
        let map = CancellationMap::default();
        let reg = map.register("a");
        assert!(!reg.token.is_cancelled());
        assert!(map.cancel("a"));
        assert!(reg.token.is_cancelled());
        assert!(!map.cancel("a"));
        assert_eq!(map.len(), 0);
    }

    #[test]
    fn re_register_cancels_previous_and_stale_finish_keeps_new_entry() {
        let map = CancellationMap::default();
        let first = map.register("a");
        let second = map.register("a");
        assert!(first.token.is_cancelled());
        assert!(!second.token.is_cancelled());
        map.finish("a", &first);
        assert_eq!(map.len(), 1);
        map.finish("a", &second);
        assert_eq!(map.len(), 0);
    }
}
