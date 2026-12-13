use tauri::State;

use crate::error::AppResult;
use crate::http::{HttpRequestPayload, HttpResponsePayload, StreamEvent};
use crate::AppState;

#[tauri::command]
pub async fn send_http_request(state: State<'_, AppState>, payload: HttpRequestPayload) -> AppResult<HttpResponsePayload> {
    let request_id = payload.request_id.clone();
    let registration = state.cancellations.register(&request_id);
    let result = state.engine.send(payload, registration.token.clone()).await;
    state.cancellations.finish(&request_id, &registration);
    result
}

#[tauri::command]
pub fn cancel_http_request(state: State<'_, AppState>, request_id: String) -> bool {
    state.cancellations.cancel(&request_id)
}

/// Streams a response (e.g. text/event-stream) to the frontend through a Tauri channel.
#[tauri::command]
pub async fn stream_http_request(
    state: State<'_, AppState>,
    payload: HttpRequestPayload,
    on_event: tauri::ipc::Channel<StreamEvent>,
) -> AppResult<()> {
    let request_id = payload.request_id.clone();
    let registration = state.cancellations.register(&request_id);
    let result = state
        .engine
        .stream(payload, registration.token.clone(), |event| {
            // A closed channel (window gone) just drops events.
            let _ = on_event.send(event);
        })
        .await;
    state.cancellations.finish(&request_id, &registration);
    result
}
