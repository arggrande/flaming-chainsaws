//! Small drawing helpers shared by the board, the Inbox and the dialogs.

use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use eframe::egui::{self, Color32, FontId, Frame, Image, Margin, RichText, Stroke, text::LayoutJob, vec2};

use crate::model::PrView;
use crate::theme::{Pair, Palette};

const LOGO_SVG: &str = include_str!("../assets/logo.svg");
const PR_SVG: &[u8] = include_bytes!("../assets/pr.svg");
const COG_SVG: &[u8] = include_bytes!("../assets/cog.svg");

fn hex(c: Color32) -> String {
    format!("#{:02x}{:02x}{:02x}", c.r(), c.g(), c.b())
}

/// The logo, with the saw in the theme's text colour. The flame keeps its own colours.
pub fn logo(p: &Palette) -> Image<'static> {
    static DARK: OnceLock<&'static [u8]> = OnceLock::new();
    static LIGHT: OnceLock<&'static [u8]> = OnceLock::new();
    let (cell, uri) = if p.dark { (&DARK, "bytes://logo-dark.svg") } else { (&LIGHT, "bytes://logo-light.svg") };
    let bytes = cell.get_or_init(|| LOGO_SVG.replace("SAW", &hex(p.text)).replace("HOLE", &hex(p.surface)).into_bytes().leak());
    Image::from_bytes(uri, *bytes)
}

/// The window's icon: the logo on a dark rounded tile, so it reads on light and dark taskbars alike.
pub fn window_icon() -> Option<egui::IconData> {
    use resvg::{tiny_skia, usvg};

    const SIZE: u32 = 256;
    // Shrinks the logo to leave a margin inside the tile, keeping it mirrored as in the top bar.
    let svg = LOGO_SVG
        .replace(
            r#"<g transform="translate(32 0) scale(-1 1)">"#,
            r##"<rect width="32" height="32" rx="7" fill="#282e33"/><g transform="translate(29.44 3.8) scale(-0.84 0.84)">"##,
        )
        .replace("SAW", "#dee4ea")
        .replace("HOLE", "#282e33");
    let tree = usvg::Tree::from_str(&svg, &usvg::Options::default()).ok()?;
    let mut pixmap = tiny_skia::Pixmap::new(SIZE, SIZE)?;
    let scale = SIZE as f32 / tree.size().width();
    resvg::render(&tree, tiny_skia::Transform::from_scale(scale, scale), &mut pixmap.as_mut());
    // The renderer's pixels have colour multiplied by alpha; the window system wants them separate.
    let rgba = pixmap.pixels().iter().flat_map(|px| { let c = px.demultiply(); [c.red(), c.green(), c.blue(), c.alpha()] }).collect();
    Some(egui::IconData { rgba, width: SIZE, height: SIZE })
}

pub fn cog_icon(tint: Color32) -> Image<'static> {
    Image::from_bytes("bytes://cog.svg", COG_SVG).tint(tint).fit_to_exact_size(vec2(16.0, 16.0))
}

fn pr_icon(tint: Color32) -> Image<'static> {
    Image::from_bytes("bytes://pr.svg", PR_SVG).tint(tint).fit_to_exact_size(vec2(12.0, 12.0))
}

/// A rounded label that is not clickable: the session count, a column's card count, a warning.
pub fn badge(ui: &mut egui::Ui, text: &str, (bg, fg): Pair) -> egui::Response {
    Frame::new()
        .fill(bg)
        .corner_radius(10)
        .inner_margin(Margin::symmetric(8, 1))
        .show(ui, |ui| ui.label(RichText::new(text).color(fg).size(12.0).strong()))
        .response
}

pub fn pr_label(pr: &PrView) -> String {
    let state = pr.state.as_deref().map(|s| format!(" ({s})")).unwrap_or_default();
    format!("Pull request {}#{}{state}", pr.repository.as_deref().unwrap_or(""), pr.number)
}

/// A pull request as a small numbered button, coloured by state. Returns true when clicked.
pub fn pr_pill(ui: &mut egui::Ui, pr: &PrView, p: &Palette) -> bool {
    let colours = p.pr_state(pr.state.as_deref());
    let (bg, fg) = colours.unwrap_or((Color32::TRANSPARENT, p.muted));
    let stroke = if colours.is_some() { Stroke::NONE } else { Stroke::new(1.0, p.border) };
    let text = RichText::new(pr.number.to_string()).color(fg).size(12.0).strong();
    let button = egui::Button::image_and_text(pr_icon(fg), text).fill(bg).stroke(stroke).corner_radius(10).small();
    ui.add(button).on_hover_text(pr_label(pr)).on_hover_cursor(egui::CursorIcon::PointingHand).clicked()
}

/// A label that wraps to at most `rows` lines and then ends in an ellipsis.
pub fn clamped(ui: &mut egui::Ui, text: &str, font: FontId, color: Color32, rows: usize) -> egui::Response {
    let mut job = LayoutJob::simple(text.to_owned(), font, color, ui.available_width());
    job.wrap.max_rows = rows;
    ui.label(job)
}

pub fn muted(ui: &mut egui::Ui, text: impl Into<String>, p: &Palette) -> egui::Response {
    ui.label(RichText::new(text).color(p.muted).size(12.0))
}

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// "5 min ago", "3 h ago", "2 d ago".
pub fn ago(ms: i64, now: i64) -> String {
    const MINUTE: i64 = 60_000;
    const HOUR: i64 = 60 * MINUTE;
    const DAY: i64 = 24 * HOUR;
    let diff = (now - ms).max(0);
    if diff < MINUTE {
        "just now".to_owned()
    } else if diff < HOUR {
        format!("{} min ago", diff / MINUTE)
    } else if diff < DAY {
        format!("{} h ago", diff / HOUR)
    } else {
        format!("{} d ago", diff / DAY)
    }
}

/// The last two folders of a path, which is usually enough to recognise a repo or worktree.
pub fn short_path(path: &str) -> String {
    let parts: Vec<&str> = path.split(['\\', '/']).filter(|p| !p.is_empty()).collect();
    if parts.len() <= 2 { path.to_owned() } else { format!("…\\{}", parts[parts.len() - 2..].join("\\")) }
}

/// The text of a card's session badge. In chainsaw mode each session is a chainsaw.
pub fn session_count_label(count: u32, chainsaw_mode: bool) -> String {
    let noun = if chainsaw_mode { "chainsaw" } else { "session" };
    format!("{count} {noun}{}", if count == 1 { "" } else { "s" })
}

/// Opens a link with the system's handler. Only web links and Claude desktop links are allowed.
pub fn open_external(url: &str) {
    if !(url.starts_with("https://") || url.starts_with("http://") || url.starts_with("claude://")) {
        return;
    }
    // No shell is involved, so nothing in the address is interpreted as a command.
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(url).spawn();
    if let Err(e) = result {
        eprintln!("Could not open {url}: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_icon_is_a_filled_square() {
        let icon = window_icon().expect("the logo renders");
        assert_eq!((icon.width, icon.height), (256, 256));
        assert_eq!(icon.rgba.len(), 256 * 256 * 4);
        let pixel = |x: usize, y: usize| &icon.rgba[(y * 256 + x) * 4..(y * 256 + x) * 4 + 4];
        assert_eq!(pixel(0, 0)[3], 0, "the corner is outside the rounded tile");
        assert_eq!(pixel(128, 250), [0x28, 0x2e, 0x33, 255], "the bottom edge is plain tile");
        // To look at it: FLAMING_CHAINSAWS_ICON_OUT=icon.png cargo test window_icon
        if let Some(path) = std::env::var_os("FLAMING_CHAINSAWS_ICON_OUT") {
            image::save_buffer(path, &icon.rgba, 256, 256, image::ColorType::Rgba8).expect("the icon saves");
        }
    }

    #[test]
    fn ago_steps_through_minutes_hours_and_days() {
        let now = 1_000_000_000;
        assert_eq!(ago(now - 5_000, now), "just now");
        assert_eq!(ago(now - 5 * 60_000, now), "5 min ago");
        assert_eq!(ago(now - 3 * 3_600_000, now), "3 h ago");
        assert_eq!(ago(now - 2 * 86_400_000, now), "2 d ago");
        assert_eq!(ago(now + 5_000, now), "just now");
    }

    #[test]
    fn short_path_keeps_the_last_two_folders() {
        assert_eq!(short_path("C:\\dev"), "C:\\dev");
        assert_eq!(short_path("C:\\dev\\widgets\\server"), "…\\widgets\\server");
        assert_eq!(short_path("/home/me/widgets/server"), "…\\widgets\\server");
    }

    #[test]
    fn session_count_label_handles_plurals_and_chainsaw_mode() {
        assert_eq!(session_count_label(1, false), "1 session");
        assert_eq!(session_count_label(0, false), "0 sessions");
        assert_eq!(session_count_label(1, true), "1 chainsaw");
        assert_eq!(session_count_label(10, true), "10 chainsaws");
    }
}
