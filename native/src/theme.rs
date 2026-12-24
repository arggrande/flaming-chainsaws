//! The board's colours, matching the web client's light and dark themes.

use eframe::egui::{self, Color32};

const fn rgb(hex: u32) -> Color32 {
    Color32::from_rgb((hex >> 16) as u8, (hex >> 8) as u8, hex as u8)
}

/// A pill's background and text colour.
pub type Pair = (Color32, Color32);

pub struct Palette {
    pub dark: bool,
    pub bg: Color32,
    pub surface: Color32,
    pub sunken: Color32,
    pub text: Color32,
    pub muted: Color32,
    pub border: Color32,
    pub accent: Color32,
    pub accent_soft: Color32,
    pub warn: Pair,
    pub error: Pair,
    pub session_title: Color32,
    pub none: Pair,
    pub low: Pair,
    pub mid: Pair,
    pub high: Pair,
    pub pr: Pair,
}

pub const DARK: Palette = Palette {
    dark: true,
    bg: rgb(0x1d2125),
    surface: rgb(0x282e33),
    sunken: rgb(0x161a1d),
    text: rgb(0xdee4ea),
    muted: rgb(0x9fadbc),
    border: rgb(0x3b444c),
    accent: rgb(0x579dff),
    accent_soft: rgb(0x1c2b41),
    warn: (rgb(0x3d2e00), rgb(0xf5cd47)),
    error: (rgb(0x42221f), rgb(0xfd9891)),
    session_title: rgb(0x9cc8ff),
    none: (rgb(0x3a424a), rgb(0xb6c2cf)),
    low: (rgb(0x24483a), rgb(0xb4e8cd)),
    mid: (rgb(0x523a1e), rgb(0xf7d2a4)),
    high: (rgb(0x552b2e), rgb(0xf5bcbc)),
    pr: (rgb(0x3d3260), rgb(0xd6c8f7)),
};

pub const LIGHT: Palette = Palette {
    dark: false,
    bg: rgb(0xf4f5f7),
    surface: rgb(0xffffff),
    sunken: rgb(0xebecf0),
    text: rgb(0x172b4d),
    muted: rgb(0x5e6c84),
    border: rgb(0xd5d9e0),
    accent: rgb(0x0c66e4),
    accent_soft: rgb(0xe9f2ff),
    warn: (rgb(0xfff3d6), rgb(0x7a4d00)),
    error: (rgb(0xffeceb), rgb(0xae2a19)),
    session_title: rgb(0x1558bc),
    none: (rgb(0xe4e6ea), rgb(0x5e6c84)),
    low: (rgb(0xd5f0e0), rgb(0x1d5c3d)),
    mid: (rgb(0xfbe3c8), rgb(0x7a4408)),
    high: (rgb(0xf9d6d6), rgb(0x8f2525)),
    pr: (rgb(0xe6dcf7), rgb(0x4b2a8a)),
};

impl Palette {
    pub fn of(ui: &egui::Ui) -> &'static Palette {
        if ui.visuals().dark_mode { &DARK } else { &LIGHT }
    }

    /// The session badge's colours: grey for none, green for 1 to 3, orange for 4 to 7, red for 8 or more.
    pub fn session_level(&self, count: u32) -> Pair {
        match count {
            0 => self.none,
            1..=3 => self.low,
            4..=7 => self.mid,
            _ => self.high,
        }
    }

    /// A pull request pill's colours by state, or `None` for one with no known state (drawn as an outline).
    pub fn pr_state(&self, state: Option<&str>) -> Option<Pair> {
        match state {
            Some("open") => Some(self.low),
            Some("draft") => Some(self.none),
            Some("merged") => Some(self.pr),
            Some("closed") => Some(self.high),
            _ => None,
        }
    }

    /// egui's own widget colours, set to match the palette.
    pub fn visuals(&self) -> egui::Visuals {
        let mut v = if self.dark { egui::Visuals::dark() } else { egui::Visuals::light() };
        v.panel_fill = self.bg;
        v.window_fill = self.surface;
        v.extreme_bg_color = self.sunken;
        v.faint_bg_color = self.sunken;
        v.override_text_color = Some(self.text);
        v.hyperlink_color = self.accent;
        v.window_stroke = egui::Stroke::new(1.0, self.border);
        v.selection.bg_fill = self.accent_soft;
        v.selection.stroke = egui::Stroke::new(1.0, self.accent);
        v.widgets.noninteractive.bg_stroke = egui::Stroke::new(1.0, self.border);
        for w in [&mut v.widgets.inactive, &mut v.widgets.hovered, &mut v.widgets.active, &mut v.widgets.open] {
            w.bg_fill = self.sunken;
            w.weak_bg_fill = self.sunken;
            w.bg_stroke = egui::Stroke::new(1.0, self.border);
            w.corner_radius = egui::CornerRadius::same(4);
        }
        v.widgets.hovered.bg_stroke = egui::Stroke::new(1.0, self.accent);
        v.widgets.active.bg_stroke = egui::Stroke::new(1.0, self.accent);
        v
    }
}
