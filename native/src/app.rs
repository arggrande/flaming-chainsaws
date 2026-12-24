//! The board window: top bar, columns of cards, the Inbox, and the card and settings dialogs.

use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use eframe::egui::{
    self, Align, DragAndDrop, FontId, Frame, Id, Key, Layout, Margin, RichText, ScrollArea, Sense, Stroke, UiBuilder, vec2,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::api::Api;
use crate::model::{BoardView, CardDetail, CardView, Inbox, SessionView};
use crate::shot::Shot;
use crate::theme::{DARK, LIGHT, Palette};
use crate::widgets::{self, ago, badge, clamped, muted, now_ms, pr_pill, session_count_label, short_path};

const REFRESH: Duration = Duration::from_secs(15);
const INBOX_DEBOUNCE: Duration = Duration::from_millis(150);
const SEARCH_DEBOUNCE: Duration = Duration::from_millis(200);
const PAGE: usize = 50;
/// The filter value for cards with no Jira ticket.
const NO_TICKET: &str = "(none)";

/// What the window remembers between runs.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Prefs {
    /// Jira project keys and `NO_TICKET`. Empty shows every card.
    filter: Vec<String>,
    chainsaw_mode: bool,
    inbox_closed: bool,
}

/// A result coming back from a request thread.
enum Msg {
    Board(Result<BoardView, String>),
    Inbox(u64, Result<Inbox, String>),
    Card(i64, Result<CardDetail, String>),
    Search(u64, Result<Vec<CardView>, String>),
    /// A change finished. `Ok(Some(id))` asks for that card to be opened.
    Done(Result<Option<i64>, String>),
}

/// Something the person did this frame, applied once the frame has been drawn.
enum Action {
    OpenCard(i64),
    CloseCard,
    Move(i64, String),
    Link(String, i64),
    Unlink(String),
    Create { card: Value, open: bool },
    Update(i64, Value),
    Hide(Vec<String>),
    OpenUrl(String),
    Copy(String),
}

/// Drag payloads: a card being moved between columns, and an Inbox session being linked to a card.
struct CardDrag(i64);
struct SessionDrag(String);

pub struct App {
    api: Api,
    tx: mpsc::Sender<Msg>,
    rx: mpsc::Receiver<Msg>,
    prefs: Prefs,

    board: Option<Arc<BoardView>>,
    offline: bool,
    message: Option<String>,
    last_refresh: Option<Instant>,

    inbox: Option<Arc<Inbox>>,
    inbox_query: String,
    inbox_limit: usize,
    inbox_seq: u64,
    inbox_dirty: Option<Instant>,

    open_card: Option<i64>,
    detail: Option<Arc<CardDetail>>,
    detail_missing: bool,
    title_edit: String,
    jira_key_edit: String,

    search_query: String,
    search_seq: u64,
    search_dirty: Option<Instant>,
    search_results: Option<Vec<CardView>>,

    new_card_text: String,
    settings_open: bool,
    confirm_hide: Option<Vec<String>>,
    copied: Option<(String, Instant)>,
    drag_label: String,
    shot: Option<Shot>,
}

fn is_jira_key(text: &str) -> bool {
    let Some((project, number)) = text.rsplit_once('-') else { return false };
    let mut chars = project.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && project.len() >= 2
        && chars.all(|c| c.is_ascii_alphanumeric())
        && !number.is_empty()
        && number.chars().all(|c| c.is_ascii_digit())
}

/// A modal dialog in the board's colours, with room around its contents.
fn dialog(ctx: &egui::Context, name: &'static str) -> egui::Modal {
    let p = if ctx.global_style().visuals.dark_mode { &DARK } else { &LIGHT };
    let frame = Frame::new().fill(p.surface).stroke(Stroke::new(1.0, p.border)).corner_radius(8).inner_margin(20);
    egui::Modal::new(Id::unique(name)).frame(frame)
}

fn matches(value: &str, project: Option<&str>) -> bool {
    if value == NO_TICKET { project.is_none() } else { project == Some(value) }
}

impl App {
    pub fn new(cc: &eframe::CreationContext<'_>, api: Api, shot: Option<Shot>) -> Self {
        egui_extras::install_image_loaders(&cc.egui_ctx);
        cc.egui_ctx.set_visuals_of(egui::Theme::Dark, DARK.visuals());
        cc.egui_ctx.set_visuals_of(egui::Theme::Light, LIGHT.visuals());
        cc.egui_ctx.all_styles_mut(|style| {
            // Labels that can be selected swallow the clicks and drags meant for the card under them.
            style.interaction.selectable_labels = false;
            style.spacing.item_spacing = vec2(8.0, 6.0);
            style.spacing.button_padding = vec2(10.0, 5.0);
        });

        let mut prefs: Prefs = cc.storage.and_then(|s| eframe::get_value(s, "prefs")).unwrap_or_default();
        if let Some(shot) = &shot {
            prefs = Prefs { chainsaw_mode: shot.view == "chainsaw", ..Prefs::default() };
        }
        let (tx, rx) = mpsc::channel();
        Self {
            api,
            tx,
            rx,
            settings_open: shot.as_ref().is_some_and(|s| s.view == "settings"),
            prefs,
            board: None,
            offline: false,
            message: None,
            last_refresh: None,
            inbox: None,
            inbox_query: String::new(),
            inbox_limit: PAGE,
            inbox_seq: 0,
            inbox_dirty: None,
            open_card: None,
            detail: None,
            detail_missing: false,
            title_edit: String::new(),
            jira_key_edit: String::new(),
            search_query: String::new(),
            search_seq: 0,
            search_dirty: None,
            search_results: None,
            new_card_text: String::new(),
            confirm_hide: None,
            copied: None,
            drag_label: String::new(),
            shot,
        }
    }

    // ---- requests -------------------------------------------------------------------------

    /// Runs a blocking request on its own thread and wakes the window when the answer is in.
    fn spawn(&self, ctx: &egui::Context, work: impl FnOnce(&Api) -> Msg + Send + 'static) {
        let (api, tx, ctx) = (self.api.clone(), self.tx.clone(), ctx.clone());
        std::thread::spawn(move || {
            let _ = tx.send(work(&api));
            ctx.request_repaint();
        });
    }

    /// Runs a change, then reloads everything. Any error the server gave is shown in a banner.
    fn run(&self, ctx: &egui::Context, work: impl FnOnce(&Api) -> Result<Option<i64>, String> + Send + 'static) {
        self.spawn(ctx, move |api| Msg::Done(work(api)));
    }

    fn fetch_inbox(&mut self, ctx: &egui::Context) {
        self.inbox_seq += 1;
        let (seq, query, limit) = (self.inbox_seq, self.inbox_query.clone(), self.inbox_limit);
        self.spawn(ctx, move |api| Msg::Inbox(seq, api.inbox(&query, limit)));
    }

    fn fetch_card(&self, ctx: &egui::Context) {
        if let Some(id) = self.open_card {
            self.spawn(ctx, move |api| Msg::Card(id, api.card(id)));
        }
    }

    fn refresh(&mut self, ctx: &egui::Context) {
        self.last_refresh = Some(Instant::now());
        self.spawn(ctx, |api| Msg::Board(api.board()));
        if !self.prefs.inbox_closed {
            self.fetch_inbox(ctx);
        }
        self.fetch_card(ctx);
    }

    fn open(&mut self, ctx: &egui::Context, id: i64) {
        self.open_card = Some(id);
        self.detail = None;
        self.detail_missing = false;
        self.title_edit.clear();
        self.jira_key_edit.clear();
        self.fetch_card(ctx);
    }

    /// Takes in finished requests and starts the ones that are due.
    fn pump(&mut self, ctx: &egui::Context) {
        while let Ok(msg) = self.rx.try_recv() {
            match msg {
                Msg::Board(Ok(board)) => {
                    self.board = Some(Arc::new(board));
                    self.offline = false;
                    if let Some(shot) = &mut self.shot {
                        shot.board_loaded();
                    }
                }
                Msg::Board(Err(_)) => self.offline = true,
                Msg::Inbox(seq, Ok(inbox)) if seq == self.inbox_seq => self.inbox = Some(Arc::new(inbox)),
                Msg::Card(id, result) if Some(id) == self.open_card => match result {
                    Ok(detail) => {
                        if self.detail.is_none() {
                            self.title_edit = detail.card.title.clone();
                        }
                        self.detail = Some(Arc::new(detail));
                    }
                    Err(_) => self.detail_missing = self.detail.is_none(),
                },
                Msg::Search(seq, Ok(cards)) if seq == self.search_seq => self.search_results = Some(cards),
                Msg::Done(result) => {
                    match result {
                        Ok(open) => {
                            self.message = None;
                            if let Some(id) = open {
                                self.open(ctx, id);
                            }
                        }
                        Err(message) => self.message = Some(message),
                    }
                    self.refresh(ctx);
                }
                _ => {}
            }
        }

        if self.last_refresh.is_none_or(|t| t.elapsed() >= REFRESH) {
            self.refresh(ctx);
        }
        if self.inbox_dirty.is_some_and(|t| t.elapsed() >= INBOX_DEBOUNCE) {
            self.inbox_dirty = None;
            self.fetch_inbox(ctx);
        }
        if self.search_dirty.is_some_and(|t| t.elapsed() >= SEARCH_DEBOUNCE) {
            self.search_dirty = None;
            self.search_seq += 1;
            let (seq, query) = (self.search_seq, self.search_query.trim().to_owned());
            if query.chars().count() < 2 {
                self.search_results = None;
            } else {
                self.spawn(ctx, move |api| Msg::Search(seq, api.search(&query).map(|r| r.cards)));
            }
        }

        if let Some(shot) = &mut self.shot {
            if let (Some(wanted), Some(board), None) = (shot.card_to_open(), &self.board, self.open_card) {
                let id = board.columns.iter().flat_map(|c| &c.cards).find(|c| wanted == 0 || c.id == wanted).map(|c| c.id);
                if let Some(id) = id {
                    self.open(ctx, id);
                }
            }
        }
    }

    fn apply(&mut self, ctx: &egui::Context, actions: Vec<Action>) {
        for action in actions {
            match action {
                Action::OpenCard(id) => self.open(ctx, id),
                Action::CloseCard => {
                    self.open_card = None;
                    self.detail = None;
                }
                Action::Move(id, column) => self.run(ctx, move |api| api.update_card(id, json!({ "columnId": column })).map(|_| None)),
                Action::Link(session, card) => self.run(ctx, move |api| api.link(&session, card).map(|_| None)),
                Action::Unlink(session) => self.run(ctx, move |api| api.unlink(&session).map(|_| None)),
                Action::Create { card, open } => self.run(ctx, move |api| api.create_card(card).map(|r| open.then_some(r.card.id))),
                Action::Update(id, change) => self.run(ctx, move |api| api.update_card(id, change).map(|_| None)),
                Action::Hide(ids) => self.run(ctx, move |api| api.hide(&ids).map(|_| None)),
                Action::OpenUrl(url) => widgets::open_external(&url),
                Action::Copy(text) => {
                    ctx.copy_text(text.clone());
                    self.copied = Some((text, Instant::now()));
                }
            }
        }
    }

    // ---- filter ---------------------------------------------------------------------------

    /// The filter buttons on offer: each project, then "No ticket" if any card has none.
    fn filter_options(board: &BoardView) -> Vec<(String, String)> {
        let mut options: Vec<(String, String)> = board.projects.iter().map(|p| (p.clone(), p.clone())).collect();
        if board.columns.iter().flat_map(|c| &c.cards).any(|c| c.project.is_none()) {
            options.push((NO_TICKET.to_owned(), "No ticket".to_owned()));
        }
        options
    }

    /// Saved filter values that are still on offer. A filter on a project that has left the board
    /// would show an empty board with no button lit to explain why.
    fn active_filter(&self, options: &[(String, String)]) -> Vec<String> {
        self.prefs.filter.iter().filter(|v| options.iter().any(|(o, _)| o == *v)).cloned().collect()
    }

    // ---- top bar --------------------------------------------------------------------------

    fn top_bar(&mut self, ui: &mut egui::Ui, actions: &mut Vec<Action>) {
        let p = Palette::of(ui);
        let Some(board) = self.board.clone() else {
            ui.horizontal(|ui| {
                ui.add(widgets::logo(p).fit_to_exact_size(vec2(40.0, 40.0)));
                ui.label(RichText::new("Flaming chainsaws").size(18.0).strong());
            });
            return;
        };
        let options = Self::filter_options(&board);
        let active = self.active_filter(&options);
        let count = |value: Option<&str>| {
            board.columns.iter().flat_map(|c| &c.cards).filter(|c| value.is_none_or(|v| matches(v, c.project.as_deref()))).count()
        };

        ui.horizontal_wrapped(|ui| {
            ui.add(widgets::logo(p).fit_to_exact_size(vec2(40.0, 40.0)));
            ui.label(RichText::new("Flaming chainsaws").size(18.0).strong());
            ui.add_space(4.0);

            if ui.add(egui::Button::new(format!("All  {}", count(None))).selected(active.is_empty())).clicked() {
                self.prefs.filter.clear();
            }
            for (value, label) in &options {
                let on = active.contains(value);
                let button = egui::Button::new(format!("{label}  {}", count(Some(value)))).selected(on);
                if ui.add(button).on_hover_text("Click to add or remove from the filter").clicked() {
                    let mut next: Vec<String> = active.iter().filter(|v| *v != value).cloned().collect();
                    if !on {
                        next.push(value.clone());
                    }
                    // Every option selected is the same as none: go back to "All".
                    self.prefs.filter = if next.len() == options.len() { Vec::new() } else { next };
                }
            }

            muted(ui, format!("{} sessions · updated {}", board.session_count, ago(board.generated_at, now_ms())), p);

            let search = ui.add(
                egui::TextEdit::singleline(&mut self.search_query).hint_text("Search cards, including archived").desired_width(230.0),
            );
            if search.changed() {
                self.search_dirty = Some(Instant::now());
            }
            self.search_dropdown(ui, search.rect, actions);

            let new_card = ui.add(egui::TextEdit::singleline(&mut self.new_card_text).hint_text("New card: title or Jira key").desired_width(200.0));
            let entered = new_card.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
            let text = self.new_card_text.trim().to_owned();
            if (ui.add_enabled(!text.is_empty(), egui::Button::new("Add")).clicked() || entered) && !text.is_empty() {
                let card = if is_jira_key(&text) { json!({ "jiraKey": text }) } else { json!({ "title": text }) };
                actions.push(Action::Create { card, open: false });
                self.new_card_text.clear();
            }

            let inbox = egui::Button::new(format!("Inbox  {}", board.inbox_count)).selected(!self.prefs.inbox_closed);
            if ui.add(inbox).clicked() {
                self.prefs.inbox_closed = !self.prefs.inbox_closed;
                self.inbox_dirty = Some(Instant::now());
            }
            if ui.add(egui::Button::image(widgets::cog_icon(p.text))).on_hover_text("Settings").clicked() {
                self.settings_open = true;
            }
        });
    }

    fn search_dropdown(&mut self, ui: &mut egui::Ui, field: egui::Rect, actions: &mut Vec<Action>) {
        let Some(results) = self.search_results.clone() else { return };
        let p = Palette::of(ui);
        let mut picked = None;
        egui::Area::new(Id::unique("search-results"))
            .order(egui::Order::Foreground)
            .fixed_pos(field.left_bottom() + vec2(0.0, 4.0))
            .show(ui.ctx(), |ui| {
                Frame::popup(ui.style()).show(ui, |ui| {
                    ui.set_width(380.0);
                    for card in &results {
                        let key = card.jira_key.as_deref().map(|k| format!("{k}  ")).unwrap_or_default();
                        let hidden = match card.hidden.as_deref() {
                            Some("archived") => "  · archived",
                            Some(_) => "  · done",
                            None => "",
                        };
                        if ui.add(egui::Button::new(format!("{key}{}{hidden}", card.title)).frame(false).truncate()).clicked() {
                            picked = Some(card.id);
                        }
                    }
                    if results.is_empty() {
                        muted(ui, "No cards match", p);
                    }
                });
            });
        if let Some(id) = picked {
            actions.push(Action::OpenCard(id));
            self.search_query.clear();
            self.search_results = None;
        }
    }

    /// Whether there is anything to say above the board. An empty banner panel would still take up room.
    fn has_banner(&self) -> bool {
        let jira = self.board.as_ref().is_some_and(|b| matches!(b.jira.state.as_str(), "unconfigured" | "error"));
        self.offline || self.message.is_some() || jira
    }

    fn banners(&mut self, ui: &mut egui::Ui) {
        let p = Palette::of(ui);
        let banner = |ui: &mut egui::Ui, colours: (egui::Color32, egui::Color32), text: &str| {
            Frame::new().fill(colours.0).inner_margin(Margin::symmetric(16, 8)).show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.label(RichText::new(text).color(colours.1));
            });
        };
        if self.offline {
            let text = if self.board.is_some() {
                "Cannot reach the board server. Showing the last data loaded."
            } else {
                "Cannot reach the board server. Start it with \"npm start\"."
            };
            banner(ui, p.error, text);
        }
        if let Some(board) = &self.board {
            match board.jira.state.as_str() {
                "unconfigured" => banner(
                    ui,
                    p.warn,
                    "Jira is not connected, so cards do not follow ticket status. Set SESSION_BOARD_JIRA_EMAIL and SESSION_BOARD_JIRA_TOKEN, then restart the server.",
                ),
                "error" => {
                    let what = if board.jira.kind.as_deref() == Some("auth") {
                        "Jira rejected the credentials. Check the email and API token."
                    } else {
                        "Jira could not be reached."
                    };
                    let since = if board.jira.last_ok_at.is_some() { "Showing the last ticket data read." } else { "No ticket data has been read yet." };
                    banner(ui, p.error, &format!("{what} {since}"));
                }
                _ => {}
            }
        }
        if let Some(message) = self.message.clone() {
            Frame::new().fill(p.error.0).inner_margin(Margin::symmetric(16, 8)).show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.horizontal(|ui| {
                    ui.label(RichText::new(&message).color(p.error.1));
                    if ui.link("Dismiss").clicked() {
                        self.message = None;
                    }
                });
            });
        }
    }

    // ---- board ----------------------------------------------------------------------------

    fn board_ui(&mut self, ui: &mut egui::Ui, actions: &mut Vec<Action>) {
        let p = Palette::of(ui);
        let Some(board) = self.board.clone() else {
            ui.label(if self.offline { "Cannot reach the board server." } else { "Loading…" });
            return;
        };
        let options = Self::filter_options(&board);
        let active = self.active_filter(&options);
        let visible = |card: &CardView| active.is_empty() || active.iter().any(|v| matches(v, card.project.as_deref()));

        let gap = 12.0;
        let columns = board.columns.len().max(1) as f32;
        let avail = ui.available_size();
        let width = ((avail.x - gap * (columns - 1.0)) / columns).max(230.0);

        ScrollArea::horizontal().id_salt("board").auto_shrink(false).show(ui, |ui| {
            ui.horizontal_top(|ui| {
                ui.spacing_mut().item_spacing.x = gap;
                for column in &board.columns {
                    let cards: Vec<&CardView> = column.cards.iter().filter(|c| visible(c)).collect();
                    ui.allocate_ui_with_layout(vec2(width, avail.y), Layout::top_down(Align::Min), |ui| {
                        let frame = Frame::new().corner_radius(8).inner_margin(8);
                        let (_, dropped) = ui.dnd_drop_zone::<CardDrag, ()>(frame, |ui| {
                            ui.set_width(width - 16.0);
                            ui.set_min_height(avail.y - 20.0);
                            ui.horizontal(|ui| {
                                ui.label(RichText::new(column.name.to_uppercase()).size(12.0).strong());
                                badge(ui, &cards.len().to_string(), p.none);
                            });
                            ScrollArea::vertical().id_salt(("column", &column.id)).auto_shrink(false).show(ui, |ui| {
                                for card in &cards {
                                    self.card_tile(ui, card, actions);
                                }
                                if cards.is_empty() {
                                    muted(ui, "Nothing here", p);
                                }
                            });
                        });
                        if let Some(drag) = dropped {
                            actions.push(Action::Move(drag.0, column.id.clone()));
                        }
                    });
                }
            });
        });
    }

    fn card_tile(&mut self, ui: &mut egui::Ui, card: &CardView, actions: &mut Vec<Action>) {
        let p = Palette::of(ui);
        let can_drag = !card.follows_jira;
        let linking = DragAndDrop::has_payload_of_type::<SessionDrag>(ui.ctx());
        let chainsaw_mode = self.prefs.chainsaw_mode;

        let builder = UiBuilder::new().id_salt(("card", card.id)).sense(Sense::click_and_drag());
        let response = ui
            .scope_builder(builder, |ui| {
                let over = ui.response().contains_pointer();
                let stroke = if over && linking { Stroke::new(2.0, p.accent) } else { Stroke::new(1.0, if over { p.muted } else { p.border }) };
                Frame::new().fill(p.surface).stroke(stroke).corner_radius(6).inner_margin(10).show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    ui.horizontal_wrapped(|ui| {
                        match &card.jira_key {
                            Some(key) => ui.label(RichText::new(key).color(p.accent).size(12.0).strong()),
                            None => muted(ui, "ad hoc", p),
                        };
                        if let Some(kind) = &card.issue_type {
                            muted(ui, kind, p);
                        }
                        if card.unmapped {
                            badge(ui, "unmapped status", p.warn).on_hover_text("This Jira status has no column mapping; placed by its Jira category");
                        }
                    });
                    clamped(ui, &card.title, FontId::proportional(14.0), p.text, 3);
                    ui.horizontal_wrapped(|ui| {
                        ui.spacing_mut().item_spacing.x = 5.0;
                        badge(ui, &session_count_label(card.session_count, chainsaw_mode), p.session_level(card.session_count));
                        for pr in card.prs.iter().take(3) {
                            if pr_pill(ui, pr, p) {
                                actions.push(Action::OpenUrl(pr.url.clone()));
                            }
                        }
                        if card.prs.len() > 3 {
                            let rest: Vec<String> = card.prs[3..].iter().map(widgets::pr_label).collect();
                            badge(ui, &format!("+{}", card.prs.len() - 3), (p.sunken, p.muted)).on_hover_text(rest.join("\n"));
                        }
                        if let Some(at) = card.last_activity {
                            muted(ui, ago(at, now_ms()), p);
                        }
                    });
                });
            })
            .response;

        let response = response.on_hover_cursor(if can_drag { egui::CursorIcon::Grab } else { egui::CursorIcon::PointingHand });
        if response.clicked() {
            actions.push(Action::OpenCard(card.id));
        }
        if can_drag && response.drag_started() {
            DragAndDrop::set_payload(ui.ctx(), CardDrag(card.id));
            self.drag_label = card.title.clone();
        }
        if let Some(session) = response.dnd_release_payload::<SessionDrag>() {
            actions.push(Action::Link(session.0.clone(), card.id));
        }
    }

    // ---- inbox ----------------------------------------------------------------------------

    fn inbox_panel(&mut self, ui: &mut egui::Ui, actions: &mut Vec<Action>) {
        let p = Palette::of(ui);
        let board = self.board.clone();
        let inbox = self.inbox.clone();
        let total = inbox.as_ref().map(|i| i.total).or(board.as_ref().map(|b| b.inbox_count as usize)).unwrap_or(0);

        ui.horizontal(|ui| {
            ui.label(RichText::new("INBOX").size(12.0).strong());
            badge(ui, &total.to_string(), p.none);
        });
        muted(ui, "Recent sessions with no card. Drag one onto a card, or use the buttons.", p);
        let filter = ui.add(egui::TextEdit::singleline(&mut self.inbox_query).hint_text("Filter sessions").desired_width(f32::INFINITY));
        if filter.changed() {
            self.inbox_limit = PAGE;
            self.inbox_dirty = Some(Instant::now());
        }
        let Some(inbox) = inbox else { return };
        if !inbox.items.is_empty() && ui.link(format!("Hide the {} listed", inbox.items.len())).clicked() {
            self.confirm_hide = Some(inbox.items.iter().map(|i| i.session_id.clone()).collect());
        }

        let cards: Vec<&CardView> = board.iter().flat_map(|b| b.columns.iter().flat_map(|c| &c.cards)).collect();
        ScrollArea::vertical().id_salt("inbox").auto_shrink(false).show(ui, |ui| {
            for item in &inbox.items {
                self.inbox_row(ui, item, &cards, actions);
            }
            if inbox.items.is_empty() {
                muted(ui, "No unlinked sessions", p);
            }
            if inbox.total > inbox.items.len() && ui.link(format!("Show more ({} left)", inbox.total - inbox.items.len())).clicked() {
                self.inbox_limit += PAGE;
                self.inbox_dirty = Some(Instant::now());
            }
        });
    }

    fn inbox_row(&mut self, ui: &mut egui::Ui, item: &SessionView, cards: &[&CardView], actions: &mut Vec<Action>) {
        let p = Palette::of(ui);
        let label = item.label();
        let builder = UiBuilder::new().id_salt(("inbox", &item.session_id)).sense(Sense::drag());
        let response = ui
            .scope_builder(builder, |ui| {
                // Leaves room for the list's scroll bar, which is drawn over the content.
                Frame::new().stroke(Stroke::new(1.0, p.border)).corner_radius(6).inner_margin(10).outer_margin(Margin { right: 10, ..Margin::ZERO }).show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    clamped(ui, label, FontId::proportional(14.0), p.text, 2);
                    ui.horizontal_wrapped(|ui| {
                        if let Some(cwd) = &item.cwd {
                            muted(ui, short_path(cwd), p).on_hover_text(cwd);
                        }
                        if let Some(branch) = item.branch() {
                            ui.label(RichText::new(branch).monospace().size(12.0).color(p.muted));
                        }
                        muted(ui, ago(item.last_modified, now_ms()), p);
                    });
                    ui.horizontal_wrapped(|ui| {
                        for suggestion in &item.suggestions {
                            match suggestion.card_id {
                                Some(card) => {
                                    if ui.small_button(format!("Link to {}", suggestion.key)).clicked() {
                                        actions.push(Action::Link(item.session_id.clone(), card));
                                    }
                                }
                                None => {
                                    if ui.small_button(format!("New card for {}", suggestion.key)).clicked() {
                                        let card = json!({ "jiraKey": suggestion.key, "sessionId": item.session_id });
                                        actions.push(Action::Create { card, open: false });
                                    }
                                }
                            }
                        }
                        egui::ComboBox::from_id_salt(("link-to", &item.session_id)).selected_text("Link to…").width(110.0).show_ui(ui, |ui| {
                            for card in cards {
                                let key = card.jira_key.as_deref().map(|k| format!("{k} · ")).unwrap_or_default();
                                let title: String = card.title.chars().take(60).collect();
                                if ui.selectable_label(false, format!("{key}{title}")).clicked() {
                                    actions.push(Action::Link(item.session_id.clone(), card.id));
                                }
                            }
                        });
                        if ui.small_button("New card").clicked() {
                            let title: String = label.chars().take(120).collect();
                            let card = json!({ "title": title, "sessionId": item.session_id });
                            actions.push(Action::Create { card, open: true });
                        }
                        if let Some(url) = &item.open_url {
                            if ui.small_button("Open").on_hover_text("Open in the Claude desktop app").clicked() {
                                actions.push(Action::OpenUrl(url.clone()));
                            }
                        }
                        if ui.small_button("Hide").clicked() {
                            actions.push(Action::Hide(vec![item.session_id.clone()]));
                        }
                    });
                });
            })
            .response
            .on_hover_cursor(egui::CursorIcon::Grab);
        if response.drag_started() {
            DragAndDrop::set_payload(ui.ctx(), SessionDrag(item.session_id.clone()));
            self.drag_label = label.to_owned();
        }
    }

    // ---- dialogs --------------------------------------------------------------------------

    fn card_dialog(&mut self, ctx: &egui::Context, actions: &mut Vec<Action>) {
        let Some(id) = self.open_card else { return };
        let area = ctx.content_rect();
        let modal = dialog(ctx, "card-dialog").show(ctx, |ui| {
            let width = 760.0_f32.min(area.width() - 60.0);
            ui.set_width(width);
            ui.set_max_width(width);
            let p = Palette::of(ui);
            if self.detail_missing {
                ui.label("This card no longer exists.");
                return;
            }
            let Some(detail) = self.detail.clone() else {
                muted(ui, "Loading…", p);
                return;
            };
            // Without a minimum, a scroll area inside a dialog collapses to a few lines.
            let tall = area.height() * 0.8;
            ScrollArea::vertical().max_height(tall).min_scrolled_height(tall).show(ui, |ui| self.card_detail(ui, id, &detail, actions));
        });
        if modal.should_close() {
            actions.push(Action::CloseCard);
        }
    }

    fn card_detail(&mut self, ui: &mut egui::Ui, id: i64, detail: &CardDetail, actions: &mut Vec<Action>) {
        let p = Palette::of(ui);
        let card = &detail.card;
        let board = self.board.clone();

        ui.horizontal_wrapped(|ui| {
            match (&card.jira_key, &card.jira_url) {
                (Some(key), Some(url)) => {
                    if ui.link(RichText::new(key).strong()).clicked() {
                        actions.push(Action::OpenUrl(url.clone()));
                    }
                }
                (Some(key), None) => {
                    ui.label(RichText::new(key).color(p.accent).strong());
                }
                _ => {
                    muted(ui, "ad hoc", p);
                }
            }
            if let Some(kind) = &card.issue_type {
                muted(ui, kind, p);
            }
            match card.hidden.as_deref() {
                Some("archived") => drop(badge(ui, "archived", p.warn)),
                Some(_) => drop(badge(ui, "done, off the board", p.warn)),
                None => {}
            }
        });

        if card.follows_jira {
            ui.label(RichText::new(&card.title).size(18.0).strong());
        } else {
            ui.horizontal(|ui| {
                let field = egui::TextEdit::singleline(&mut self.title_edit).font(FontId::proportional(16.0)).desired_width(ui.available_width() - 90.0);
                let entered = ui.add(field).lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
                let title = self.title_edit.trim().to_owned();
                let changed = !title.is_empty() && title != card.title;
                if (ui.add_enabled(changed, egui::Button::new("Rename")).clicked() || entered) && changed {
                    actions.push(Action::Update(id, json!({ "title": title })));
                }
            });
        }

        ui.add_space(4.0);
        egui::Grid::new("facts").num_columns(2).spacing(vec2(16.0, 6.0)).show(ui, |ui| {
            muted(ui, "Column", p);
            let columns = board.as_ref().map(|b| b.columns.as_slice()).unwrap_or_default();
            let name = columns.iter().find(|c| c.id == card.column_id).map_or(card.column_id.as_str(), |c| c.name.as_str());
            if card.follows_jira {
                ui.horizontal(|ui| {
                    ui.label(name);
                    muted(ui, format!("· follows Jira status “{}”", card.status.as_deref().unwrap_or("")), p);
                });
            } else {
                egui::ComboBox::from_id_salt("column").selected_text(name).show_ui(ui, |ui| {
                    for column in columns {
                        if ui.selectable_label(column.id == card.column_id, &column.name).clicked() && column.id != card.column_id {
                            actions.push(Action::Update(id, json!({ "columnId": column.id })));
                        }
                    }
                });
            }
            ui.end_row();
            if let Some(sprint) = &card.sprint {
                muted(ui, "Sprint", p);
                ui.label(sprint);
                ui.end_row();
            }
            if let Some(assignee) = &card.assignee {
                muted(ui, "Assignee", p);
                ui.label(assignee);
                ui.end_row();
            }
            if let (Some(key), false) = (&card.jira_key, card.follows_jira) {
                muted(ui, "Jira", p);
                muted(ui, format!("No data for {key} yet. It will follow Jira once the ticket has been read."), p);
                ui.end_row();
            }
        });

        if card.jira_key.is_none() {
            ui.horizontal(|ui| {
                let field = egui::TextEdit::singleline(&mut self.jira_key_edit).hint_text("Jira key, e.g. ABC-123").desired_width(200.0);
                let entered = ui.add(field).lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
                let key = self.jira_key_edit.trim().to_owned();
                if (ui.add_enabled(!key.is_empty(), egui::Button::new("Link to ticket")).clicked() || entered) && !key.is_empty() {
                    actions.push(Action::Update(id, json!({ "jiraKey": key })));
                    self.jira_key_edit.clear();
                }
            });
        }

        ui.add_space(8.0);
        ui.horizontal(|ui| {
            ui.label(RichText::new("Sessions").size(14.0).strong());
            let count = detail.sessions.len() as u32;
            badge(ui, &count.to_string(), p.session_level(count));
        });
        for session in &detail.sessions {
            self.session_row(ui, session, actions);
        }
        if detail.sessions.is_empty() {
            muted(ui, "No sessions yet. Drag one onto the card from the Inbox.", p);
        }

        ui.add_space(8.0);
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            let archived = card.hidden.as_deref() == Some("archived");
            if ui.button(if archived { "Restore card" } else { "Archive card" }).clicked() {
                actions.push(Action::Update(id, json!({ "archived": !archived })));
            }
            if card.jira_key.is_some() && !card.follows_jira && ui.button("Remove Jira key").clicked() {
                actions.push(Action::Update(id, json!({ "jiraKey": Value::Null })));
            }
        });
    }

    fn session_row(&mut self, ui: &mut egui::Ui, session: &SessionView, actions: &mut Vec<Action>) {
        let p = Palette::of(ui);
        Frame::new().stroke(Stroke::new(1.0, p.border)).corner_radius(6).inner_margin(10).show(ui, |ui| {
            ui.set_width(ui.available_width());
            let title = RichText::new(session.label()).color(p.session_title).size(15.0).strong();
            match &session.open_url {
                Some(url) => {
                    let label = ui.add(egui::Label::new(title).sense(Sense::click()).truncate());
                    if label.on_hover_cursor(egui::CursorIcon::PointingHand).on_hover_text("Open in the Claude desktop app").clicked() {
                        actions.push(Action::OpenUrl(url.clone()));
                    }
                }
                None => {
                    ui.add(egui::Label::new(title).truncate());
                }
            }
            ui.horizontal_wrapped(|ui| {
                if let Some(cwd) = &session.cwd {
                    muted(ui, cwd, p);
                }
                if let Some(branch) = session.branch() {
                    ui.label(RichText::new(branch).monospace().size(12.0).color(p.muted));
                }
                muted(ui, ago(session.last_modified, now_ms()), p);
                muted(ui, if session.link_source.as_deref() == Some("auto") { "linked automatically" } else { "linked by hand" }, p);
            });
            if !session.prs.is_empty() {
                ui.horizontal_wrapped(|ui| {
                    ui.spacing_mut().item_spacing.x = 5.0;
                    for pr in &session.prs {
                        if pr_pill(ui, pr, p) {
                            actions.push(Action::OpenUrl(pr.url.clone()));
                        }
                    }
                });
            }
            ui.add_space(4.0);
            Frame::new().fill(p.sunken).corner_radius(4).inner_margin(Margin::symmetric(8, 6)).show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.add(egui::Label::new(RichText::new(&session.resume_command).monospace().size(12.0)).selectable(true).wrap());
            });
            ui.horizontal(|ui| {
                if let Some(url) = &session.open_url {
                    if ui.small_button("Open in Claude").clicked() {
                        actions.push(Action::OpenUrl(url.clone()));
                    }
                }
                let copied = self.copied.as_ref().is_some_and(|(text, at)| *text == session.resume_command && at.elapsed() < Duration::from_millis(1500));
                if ui.small_button(if copied { "Copied" } else { "Copy resume command" }).clicked() {
                    actions.push(Action::Copy(session.resume_command.clone()));
                }
                if ui.small_button("Unlink").clicked() {
                    actions.push(Action::Unlink(session.session_id.clone()));
                }
            });
        });
    }

    fn settings_dialog(&mut self, ctx: &egui::Context) {
        if !self.settings_open {
            return;
        }
        let modal = dialog(ctx, "settings").show(ctx, |ui| {
            ui.set_width(340.0);
            let p = Palette::of(ui);
            ui.label(RichText::new("Settings").size(18.0).strong());
            ui.add_space(6.0);
            ui.checkbox(&mut self.prefs.chainsaw_mode, RichText::new("Chainsaw mode").strong());
            muted(ui, "Count sessions as chainsaws on the cards.", p);
            ui.add_space(8.0);
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui.button("Close").clicked() {
                    ui.close();
                }
            });
        });
        if modal.should_close() {
            self.settings_open = false;
        }
    }

    fn confirm_hide_dialog(&mut self, ctx: &egui::Context, actions: &mut Vec<Action>) {
        let Some(ids) = self.confirm_hide.clone() else { return };
        let mut close = false;
        let modal = dialog(ctx, "confirm-hide").show(ctx, |ui| {
            ui.set_width(380.0);
            ui.label(format!("Hide these {} sessions from the Inbox? They stay on disk and can still be linked later.", ids.len()));
            ui.add_space(8.0);
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui.button("Hide").clicked() {
                    actions.push(Action::Hide(ids.clone()));
                    close = true;
                }
                if ui.button("Cancel").clicked() {
                    close = true;
                }
            });
        });
        if close || modal.should_close() {
            self.confirm_hide = None;
        }
    }

    /// While something is dragged, shows what it is next to the pointer.
    fn drag_ghost(&mut self, ctx: &egui::Context) {
        if !DragAndDrop::has_any_payload(ctx) {
            return;
        }
        let Some(pointer) = ctx.pointer_interact_pos() else { return };
        ctx.set_cursor_icon(egui::CursorIcon::Grabbing);
        let label: String = self.drag_label.chars().take(60).collect();
        egui::Area::new(Id::unique("drag-ghost")).order(egui::Order::Tooltip).interactable(false).fixed_pos(pointer + vec2(12.0, 12.0)).show(ctx, |ui| {
            let p = Palette::of(ui);
            Frame::new().fill(p.surface).stroke(Stroke::new(1.0, p.accent)).corner_radius(6).inner_margin(Margin::symmetric(10, 6)).show(ui, |ui| {
                ui.label(label);
            });
        });
    }
}

impl eframe::App for App {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        self.pump(&ctx);
        let p = Palette::of(ui);
        let mut actions = Vec::new();

        egui::Panel::top("top").frame(Frame::new().fill(p.surface).inner_margin(Margin::symmetric(16, 10))).show(ui, |ui| {
            self.top_bar(ui, &mut actions);
        });
        if self.has_banner() {
            egui::Panel::top("banners").frame(Frame::new().fill(p.bg)).show_separator_line(false).show(ui, |ui| {
                ui.spacing_mut().item_spacing.y = 0.0;
                self.banners(ui);
            });
        }
        if !self.prefs.inbox_closed {
            egui::Panel::right("inbox").default_size(340.0).min_size(260.0).frame(Frame::new().fill(p.surface).inner_margin(12)).show(ui, |ui| {
                self.inbox_panel(ui, &mut actions);
            });
        }
        egui::CentralPanel::default().frame(Frame::new().fill(p.bg).inner_margin(12)).show(ui, |ui| {
            self.board_ui(ui, &mut actions);
        });

        self.card_dialog(&ctx, &mut actions);
        self.settings_dialog(&ctx);
        self.confirm_hide_dialog(&ctx, &mut actions);
        self.drag_ghost(&ctx);
        self.apply(&ctx, actions);

        if let Some(shot) = &mut self.shot {
            shot.tick(&ctx);
        }
        // Keeps "5 min ago" moving and the 15 second refresh firing while nothing else happens.
        ctx.request_repaint_after(Duration::from_secs(1));
    }

    fn save(&mut self, storage: &mut dyn eframe::Storage) {
        if self.shot.is_none() {
            eframe::set_value(storage, "prefs", &self.prefs);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_jira_keys() {
        for key in ["ABC-1", "abc-123", "A1B-77"] {
            assert!(is_jira_key(key), "{key}");
        }
        for not in ["ABC", "ABC-", "-12", "A-1", "1AB-2", "ABC-12x", "fix the build", "AB C-1"] {
            assert!(!is_jira_key(not), "{not}");
        }
    }

    #[test]
    fn filter_values_match_projects_and_no_ticket() {
        assert!(matches("ABC", Some("ABC")));
        assert!(!matches("ABC", Some("XYZ")));
        assert!(!matches("ABC", None));
        assert!(matches(NO_TICKET, None));
        assert!(!matches(NO_TICKET, Some("ABC")));
    }
}
