//! Shapes returned by the board server. Kept in step with `server/src/board.ts` by hand.

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrView {
    pub url: String,
    pub number: i64,
    pub repository: Option<String>,
    /// open, draft, merged or closed; `None` when it has not been or cannot be read.
    #[serde(default)]
    pub state: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardView {
    pub id: i64,
    pub title: String,
    pub jira_key: Option<String>,
    pub project: Option<String>,
    pub jira_url: Option<String>,
    pub column_id: String,
    pub follows_jira: bool,
    #[serde(default)]
    pub unmapped: bool,
    pub status: Option<String>,
    pub issue_type: Option<String>,
    pub sprint: Option<String>,
    pub assignee: Option<String>,
    pub session_count: u32,
    #[serde(default)]
    pub prs: Vec<PrView>,
    pub last_activity: Option<i64>,
    /// Only on a card from search or card detail: "archived" or "old-done" when the board hides it.
    #[serde(default)]
    pub hidden: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ColumnView {
    pub id: String,
    pub name: String,
    pub cards: Vec<CardView>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraState {
    pub state: String,
    pub kind: Option<String>,
    pub last_ok_at: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardView {
    pub columns: Vec<ColumnView>,
    #[serde(default)]
    pub projects: Vec<String>,
    pub jira: JiraState,
    pub inbox_count: u32,
    pub session_count: u32,
    pub generated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub key: String,
    pub card_id: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub session_id: String,
    pub title: Option<String>,
    pub first_prompt: Option<String>,
    pub cwd: Option<String>,
    pub git_branch: Option<String>,
    pub last_modified: i64,
    pub link_source: Option<String>,
    #[serde(default)]
    pub prs: Vec<PrView>,
    pub resume_command: String,
    pub open_url: Option<String>,
    /// Only on an Inbox item: the Jira keys found in the session.
    #[serde(default)]
    pub suggestions: Vec<Suggestion>,
}

impl SessionView {
    /// The session's title, else its first prompt, else its id.
    pub fn label(&self) -> &str {
        fn pick(s: &Option<String>) -> Option<&str> {
            s.as_deref().map(str::trim).filter(|t| !t.is_empty())
        }
        pick(&self.title).or(pick(&self.first_prompt)).unwrap_or(&self.session_id)
    }

    /// The branch, unless there is none worth showing.
    pub fn branch(&self) -> Option<&str> {
        self.git_branch.as_deref().filter(|b| !b.is_empty() && *b != "HEAD")
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct Inbox {
    pub total: usize,
    pub items: Vec<SessionView>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CardDetail {
    pub card: CardView,
    pub sessions: Vec<SessionView>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SearchResult {
    pub cards: Vec<CardView>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CardResult {
    pub card: CardView,
}
