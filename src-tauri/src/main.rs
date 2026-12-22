// Sans console derrière le jeu ; elle reste en développement, pour les messages.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{webview::WebviewWindowBuilder, WebviewWindow};

/// F11 appartient au navigateur sur le Web : ici, c'est à la fenêtre de le faire.
/// Le jeu n'en sait rien, son code reste celui du Web. Les cadres internes sont couverts aussi,
/// pour que la touche marche pendant un essai dans l'éditeur.
const FULLSCREEN_KEY: &str = r#"
addEventListener('keydown', (event) => {
  if (event.key !== 'F11') return;
  event.preventDefault();
  if (!event.repeat) window.top.__TAURI_INTERNALS__.invoke('toggle_fullscreen');
}, true);
"#;

#[tauri::command]
fn toggle_fullscreen(window: WebviewWindow) -> Result<(), tauri::Error> {
    window.set_fullscreen(!window.is_fullscreen()?)
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![toggle_fullscreen])
        .setup(|app| {
            let config = app.config().app.windows[0].clone();
            // Clips et level.json : le téléchargement du navigateur les range dans Téléchargements et l'affiche.
            WebviewWindowBuilder::from_config(app.handle(), &config)?
                .initialization_script_for_all_frames(FULLSCREEN_KEY)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("la fenêtre n'a pas pu s'ouvrir");
}
