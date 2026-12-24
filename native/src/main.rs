//! A native window onto the Flaming chainsaws board. It talks to the same local server as the
//! web client and offers the same things; the server still does all the work.

// Without this a release build opens a console window behind the board.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod api;
mod app;
mod model;
mod shot;
mod theme;
mod widgets;

use eframe::egui;

const DEFAULT_URL: &str = "http://127.0.0.1:4317";

fn main() -> eframe::Result {
    // The server's address: the first argument, else FLAMING_CHAINSAWS_URL, else the default port.
    let base = std::env::args().nth(1).or_else(|| std::env::var("FLAMING_CHAINSAWS_URL").ok()).unwrap_or_else(|| DEFAULT_URL.to_owned());
    let api = api::Api::new(&base);

    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title(format!("Flaming chainsaws — {}", api.base()))
            .with_inner_size([1440.0, 900.0])
            .with_min_inner_size([720.0, 480.0]),
        ..Default::default()
    };
    eframe::run_native("flaming-chainsaws", options, Box::new(move |cc| Ok(Box::new(app::App::new(cc, api, shot::Shot::from_env())))))
}
