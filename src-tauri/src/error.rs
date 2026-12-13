use serde::ser::SerializeStruct;
use serde::{Serialize, Serializer};

/// Application-wide error. Serialised to the frontend as `{ kind, message }`,
/// matching the web proxy's error payload.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Request cancelled")]
    Cancelled,
    #[error("No response was received within {0} ms")]
    Timeout(u64),
    #[error("{message}")]
    Network { code: NetworkCode, message: String },
    #[error("{0}")]
    InvalidRequest(String),
    #[error("{0}")]
    Storage(String),
    #[error("{0}")]
    Internal(String),
}

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        AppError::Storage(format!("Database error: {e}"))
    }
}

/// Network failure classes; serialised as the shared `HttpErrorCode` strings.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetworkCode {
    ConnectionRefused,
    HostNotFound,
    SelfSignedCert,
    CertInvalid,
    Other,
}

impl AppError {
    pub fn network(code: NetworkCode, message: impl Into<String>) -> Self {
        AppError::Network { code, message: message.into() }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            AppError::Cancelled => "cancelled",
            AppError::Timeout(_) => "timeout",
            AppError::Network { .. } => "network",
            AppError::InvalidRequest(_) => "invalid_request",
            AppError::Storage(_) => "storage",
            AppError::Internal(_) => "internal",
        }
    }

    /// Mirrors `HttpErrorCode` in `src/types/http.ts`.
    pub fn code(&self) -> &'static str {
        match self {
            AppError::Cancelled => "CANCELLED",
            AppError::Timeout(_) => "TIMEOUT",
            AppError::Network { code, .. } => match code {
                NetworkCode::ConnectionRefused => "ECONNREFUSED",
                NetworkCode::HostNotFound => "ENOTFOUND",
                NetworkCode::SelfSignedCert => "SELF_SIGNED_CERT",
                NetworkCode::CertInvalid => "CERT_INVALID",
                NetworkCode::Other => "NETWORK_ERROR",
            },
            AppError::InvalidRequest(_) => "INVALID_REQUEST",
            AppError::Storage(_) | AppError::Internal(_) => "INTERNAL",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut s = serializer.serialize_struct("AppError", 3)?;
        s.serialize_field("kind", self.kind())?;
        s.serialize_field("code", self.code())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serialises_as_kind_and_message() {
        let json = serde_json::to_value(AppError::Timeout(500)).unwrap();
        assert_eq!(json["kind"], "timeout");
        assert_eq!(json["code"], "TIMEOUT");
        assert_eq!(json["message"], "No response was received within 500 ms");
        let json = serde_json::to_value(AppError::network(NetworkCode::ConnectionRefused, "x")).unwrap();
        assert_eq!(json["kind"], "network");
        assert_eq!(json["code"], "ECONNREFUSED");
    }
}
