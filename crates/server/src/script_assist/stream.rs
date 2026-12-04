use std::convert::Infallible;

use axum::http::{HeaderValue, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use futures::stream;
use tokio::sync::mpsc;

use super::{AssistEvent, AssistRefusal, KEEPALIVE, Started};

const EVENT_BACKLOG: usize = 16;

fn frame(event: &AssistEvent) -> Event {
    let (name, built) = match event {
        AssistEvent::Progress(progress) => ("progress", Event::default().event("progress").json_data(progress)),
        AssistEvent::Result(result) => ("result", Event::default().event("result").json_data(result)),
    };
    built.unwrap_or_else(|_| Event::default().event(name).data("{}"))
}

pub fn event_stream(started: Started) -> Response {
    event_stream_holding(started, ())
}

pub fn event_stream_holding<G: Send + 'static>(started: Started, guard: G) -> Response {
    let (sender, receiver) = mpsc::channel(EVENT_BACKLOG);
    tokio::spawn(async move {
        let _guard = guard;
        started.run(sender).await
    });
    let body = stream::unfold(receiver, |mut receiver| async move { receiver.recv().await.map(|event| (Ok::<_, Infallible>(frame(&event)), receiver)) });
    let mut response = Sse::new(body).keep_alive(KeepAlive::new().interval(KEEPALIVE).text("keepalive")).into_response();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
    response
}

pub fn refusal_response(refusal: &AssistRefusal) -> Response {
    let status = StatusCode::from_u16(refusal.code.status()).unwrap_or(StatusCode::SERVICE_UNAVAILABLE);
    let mut response = (status, axum::Json(refusal)).into_response();
    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}
