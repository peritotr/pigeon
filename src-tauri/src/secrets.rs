//! Secret environment values live in the OS credential store (macOS Keychain, Windows Credential
//! Manager, Secret Service on Linux) instead of the SQLite file. When no store is available the
//! values stay in the database, as before, and the Settings screen says so.
use crate::error::{AppError, AppResult};

/// Kept from the pre-Pigeon name (like the bundle identifier) so existing Keychain entries stay readable.
pub const SERVICE: &str = "dev.apiclient.desktop";

pub trait SecretStore: Send + Sync {
    /// `Ok(None)` when there is no entry.
    fn get(&self, account: &str) -> AppResult<Option<String>>;
    fn set(&self, account: &str, value: &str) -> AppResult<()>;
    /// Deleting a missing entry is not an error.
    fn delete(&self, account: &str) -> AppResult<()>;
    /// Human-readable name, or None when secrets fall back to the database.
    fn label(&self) -> Option<&'static str>;
}

/// The platform credential store via `keyring`.
pub struct OsKeyring;

fn platform_label() -> &'static str {
    if cfg!(target_os = "macos") {
        "macOS Keychain"
    } else if cfg!(target_os = "windows") {
        "Windows Credential Manager"
    } else {
        "Secret Service"
    }
}

fn keyring_error(e: keyring::Error) -> AppError {
    AppError::Storage(format!("{}: {e}", platform_label()))
}

impl SecretStore for OsKeyring {
    fn get(&self, account: &str) -> AppResult<Option<String>> {
        match keyring::Entry::new(SERVICE, account).map_err(keyring_error)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(keyring_error(e)),
        }
    }
    fn set(&self, account: &str, value: &str) -> AppResult<()> {
        keyring::Entry::new(SERVICE, account).map_err(keyring_error)?.set_password(value).map_err(keyring_error)
    }
    fn delete(&self, account: &str) -> AppResult<()> {
        match keyring::Entry::new(SERVICE, account).map_err(keyring_error)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(keyring_error(e)),
        }
    }
    fn label(&self) -> Option<&'static str> {
        keyring::Entry::store_status().is_ok().then(platform_label)
    }
}

/// Keychain account for one variable of one environment.
pub fn account(env_id: &str, var_id: &str) -> String {
    format!("env/{env_id}/{var_id}")
}

/// The store plus the accounts that could not be read this session (so a save does not delete them).
pub struct Secrets {
    pub store: Box<dyn SecretStore>,
    unreadable: std::sync::Mutex<std::collections::HashSet<String>>,
}

impl Secrets {
    pub fn new(store: Box<dyn SecretStore>) -> Self {
        Self { store, unreadable: Default::default() }
    }

    pub fn available(&self) -> bool {
        self.store.label().is_some()
    }

    /// Reads a value; failures are remembered and read as empty.
    pub fn read(&self, account: &str) -> String {
        match self.store.get(account) {
            Ok(v) => {
                if let Ok(mut u) = self.unreadable.lock() {
                    u.remove(account);
                }
                v.unwrap_or_default()
            }
            Err(_) => {
                if let Ok(mut u) = self.unreadable.lock() {
                    u.insert(account.to_string());
                }
                String::new()
            }
        }
    }

    pub fn was_unreadable(&self, account: &str) -> bool {
        self.unreadable.lock().map(|u| u.contains(account)).unwrap_or(false)
    }
}

#[cfg(test)]
pub mod memory {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    use super::*;

    /// In-memory store for tests; `fail` makes writes fail like an unavailable keychain.
    #[derive(Default)]
    pub struct MemoryStore {
        pub entries: Mutex<HashMap<String, String>>,
        pub fail: AtomicBool,
    }

    impl MemoryStore {
        pub fn snapshot(&self) -> HashMap<String, String> {
            self.entries.lock().unwrap().clone()
        }
        pub fn set_failing(&self, fail: bool) {
            self.fail.store(fail, Ordering::SeqCst);
        }
    }

    impl SecretStore for MemoryStore {
        fn get(&self, account: &str) -> AppResult<Option<String>> {
            if self.fail.load(Ordering::SeqCst) {
                return Err(AppError::Storage("store unavailable".into()));
            }
            Ok(self.entries.lock().unwrap().get(account).cloned())
        }
        fn set(&self, account: &str, value: &str) -> AppResult<()> {
            if self.fail.load(Ordering::SeqCst) {
                return Err(AppError::Storage("store unavailable".into()));
            }
            self.entries.lock().unwrap().insert(account.into(), value.into());
            Ok(())
        }
        fn delete(&self, account: &str) -> AppResult<()> {
            self.entries.lock().unwrap().remove(account);
            Ok(())
        }
        fn label(&self) -> Option<&'static str> {
            (!self.fail.load(Ordering::SeqCst)).then_some("Memory")
        }
    }
}

#[cfg(test)]
mod os_keyring {
    use super::*;

    /// Writes, reads and deletes one entry in the real OS credential store.
    /// Run on purpose: `cargo test os_keyring -- --ignored`.
    #[test]
    #[ignore]
    fn round_trip_in_the_os_store() {
        let store = OsKeyring;
        assert!(store.label().is_some(), "no OS credential store available");
        let acct = format!("selftest/{}", std::process::id());
        store.set(&acct, "value-1").unwrap();
        assert_eq!(store.get(&acct).unwrap().as_deref(), Some("value-1"));
        store.set(&acct, "value-2").unwrap();
        assert_eq!(store.get(&acct).unwrap().as_deref(), Some("value-2"));
        store.delete(&acct).unwrap();
        assert_eq!(store.get(&acct).unwrap(), None);
        store.delete(&acct).unwrap();
    }
}

