//! Talks to the board server. Every call blocks, so the app runs each one on its own thread.

use std::time::Duration;

use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::model::{BoardView, CardDetail, CardResult, Inbox, SearchResult};

#[derive(Clone)]
pub struct Api {
    agent: ureq::Agent,
    base: String,
}

/// Percent-encodes a value for use in a URL path segment or query value.
pub fn encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

impl Api {
    pub fn new(base: &str) -> Self {
        let config = ureq::Agent::config_builder()
            // Read the server's own error message instead of a bare status code.
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(10)))
            .build();
        Self { agent: config.into(), base: base.trim_end_matches('/').to_owned() }
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    fn request<T: DeserializeOwned>(&self, method: &str, path: &str, body: Option<Value>) -> Result<T, String> {
        let url = format!("{}{}", self.base, path);
        let body = body.unwrap_or_else(|| json!({}));
        let result = match method {
            "GET" => self.agent.get(&url).call(),
            "DELETE" => self.agent.delete(&url).call(),
            "POST" => self.agent.post(&url).send_json(&body),
            "PATCH" => self.agent.patch(&url).send_json(&body),
            "PUT" => self.agent.put(&url).send_json(&body),
            other => return Err(format!("Unsupported method {other}")),
        };
        let mut response = result.map_err(|_| "Cannot reach the board server. Start it with \"npm start\".".to_owned())?;
        let status = response.status().as_u16();
        let data: Value = response.body_mut().read_json().unwrap_or(Value::Null);
        if !(200..300).contains(&status) {
            let message = data.get("error").and_then(Value::as_str).map(str::to_owned);
            return Err(message.unwrap_or_else(|| format!("Request failed ({status})")));
        }
        serde_json::from_value(data).map_err(|e| format!("The server sent something unexpected: {e}"))
    }

    pub fn board(&self) -> Result<BoardView, String> {
        self.request("GET", "/api/board", None)
    }

    pub fn inbox(&self, query: &str, limit: usize) -> Result<Inbox, String> {
        self.request("GET", &format!("/api/inbox?q={}&limit={limit}", encode(query)), None)
    }

    pub fn search(&self, query: &str) -> Result<SearchResult, String> {
        self.request("GET", &format!("/api/search?q={}", encode(query)), None)
    }

    pub fn card(&self, id: i64) -> Result<CardDetail, String> {
        self.request("GET", &format!("/api/cards/{id}"), None)
    }

    pub fn create_card(&self, card: Value) -> Result<CardResult, String> {
        self.request("POST", "/api/cards", Some(card))
    }

    pub fn update_card(&self, id: i64, change: Value) -> Result<CardResult, String> {
        self.request("PATCH", &format!("/api/cards/{id}"), Some(change))
    }

    pub fn hide(&self, session_ids: &[String]) -> Result<Value, String> {
        self.request("POST", "/api/inbox/hide", Some(json!({ "sessionIds": session_ids })))
    }

    pub fn link(&self, session_id: &str, card_id: i64) -> Result<Value, String> {
        self.request("PUT", &format!("/api/sessions/{}/link", encode(session_id)), Some(json!({ "cardId": card_id })))
    }

    pub fn unlink(&self, session_id: &str) -> Result<Value, String> {
        self.request("DELETE", &format!("/api/sessions/{}/link", encode(session_id)), None)
    }
}

#[cfg(test)]
mod tests {
    use super::encode;

    #[test]
    fn encodes_everything_but_unreserved_characters() {
        assert_eq!(encode("abc-DEF_1.2~"), "abc-DEF_1.2~");
        assert_eq!(encode("a b&c=d/e?"), "a%20b%26c%3Dd%2Fe%3F");
        assert_eq!(encode("é"), "%C3%A9");
    }
}
