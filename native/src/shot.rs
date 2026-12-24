//! A way to check the window without a person watching: when `FLAMING_CHAINSAWS_SHOT` names a
//! file, the app loads the board, saves a picture of its window there as a PNG, and exits.
//! `FLAMING_CHAINSAWS_SHOT_VIEW` picks what is showing: `card` (the first card's dialog),
//! `card:<id>`, `settings`, or `chainsaw` (the board in chainsaw mode). Nothing is saved to
//! the window's remembered settings in this mode.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use eframe::egui;

/// Long enough for the card dialog's own request and the icons to arrive after the board has.
const SETTLE: Duration = Duration::from_millis(2500);

pub struct Shot {
    path: PathBuf,
    pub view: String,
    loaded_at: Option<Instant>,
    requested: bool,
    done: Arc<AtomicBool>,
}

impl Shot {
    pub fn from_env() -> Option<Self> {
        let path = std::env::var_os("FLAMING_CHAINSAWS_SHOT")?;
        Some(Self {
            path: PathBuf::from(path),
            view: std::env::var("FLAMING_CHAINSAWS_SHOT_VIEW").unwrap_or_default(),
            loaded_at: None,
            requested: false,
            done: Arc::new(AtomicBool::new(false)),
        })
    }

    pub fn board_loaded(&mut self) {
        self.loaded_at.get_or_insert_with(Instant::now);
    }

    /// The card whose dialog should be showing: `Some(0)` for the first card on the board.
    pub fn card_to_open(&self) -> Option<i64> {
        match self.view.strip_prefix("card") {
            Some("") => Some(0),
            Some(rest) => rest.strip_prefix(':').and_then(|id| id.parse().ok()),
            None => None,
        }
    }

    pub fn tick(&mut self, ctx: &egui::Context) {
        if self.done.load(Ordering::Relaxed) {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        }
        if self.requested || self.loaded_at.is_none_or(|at| at.elapsed() < SETTLE) {
            ctx.request_repaint_after(Duration::from_millis(100));
            return;
        }
        self.requested = true;
        let (path, done, wake) = (self.path.clone(), self.done.clone(), ctx.clone());
        ctx.request_screenshot(move |image| {
            let [width, height] = image.resolution();
            let saved = image::save_buffer(&path, image.as_raw(), width as u32, height as u32, image::ColorType::Rgba8);
            if let Err(e) = saved {
                eprintln!("Could not save {}: {e}", path.display());
            }
            done.store(true, Ordering::Relaxed);
            wake.request_repaint();
        });
    }
}
