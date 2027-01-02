use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tauri::ipc::Channel;

const DEFAULT_OLLAMA_URL: &str = "http://127.0.0.1:11434";
const DEFAULT_GEMINI_MODEL: &str = "gemini-2.5-flash";

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub status: String,
    pub models: Vec<String>,
    pub agent: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatNote {
    pub id: String,
    pub title: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSettings {
    pub provider: Option<String>,
    pub model: Option<String>,
    pub ollama_url: Option<String>,
    pub api_key: Option<String>,
    pub api_base_url: Option<String>,
    pub max_output_tokens: Option<u32>,
    pub temperature: Option<f64>,
    pub max_context_notes: Option<usize>,
    pub system_prompt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub query: String,
    pub notes: Vec<ChatNote>,
    pub active_note_id: Option<String>,
    pub settings: ChatSettings,
    #[serde(default)]
    pub history: Vec<ChatMessage>,
    #[serde(default)]
    pub open_note_ids: Vec<String>,
    #[serde(default)]
    pub rag_context: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatResponse {
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
    pub used_ollama: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actions: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "event", content = "data")]
pub enum ChatStreamEvent {
    Chunk { content: String },
    Thinking { content: String },
}

fn http_client(timeout_secs: u64) -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))
}

fn normalize_ollama_url(url: Option<&str>) -> String {
    let trimmed = url.unwrap_or("").trim();
    if trimmed.is_empty() {
        DEFAULT_OLLAMA_URL.to_string()
    } else {
        trimmed.trim_end_matches('/').to_string()
    }
}

pub fn resolve_provider_base_url(
    provider: &str,
    api_base_url: Option<&str>,
) -> Result<String, String> {
    let raw = api_base_url.unwrap_or("").trim();
    if !raw.is_empty() {
        return Ok(raw.trim_end_matches('/').to_string());
    }
    match provider {
        "openai" => Ok("https://api.openai.com/v1".to_string()),
        "openrouter" => Ok("https://openrouter.ai/api/v1".to_string()),
        "nvidia-nim" => Ok("https://integrate.api.nvidia.com/v1".to_string()),
        _ => Err("API base URL is required for openai-compatible provider".to_string()),
    }
}

pub fn resolve_openai_base_url(
    provider: &str,
    api_base_url: Option<&str>,
) -> Result<String, String> {
    let base = resolve_provider_base_url(provider, api_base_url)?;
    if base.ends_with("/chat/completions") {
        Ok(base)
    } else {
        Ok(format!("{}/chat/completions", base))
    }
}

pub fn is_note_edit_request(query: &str) -> bool {
    let q = query.to_lowercase();
    let keywords = [
        "rename note",
        "rename this note",
        "change note",
        "edit note",
        "update note",
        "modify note",
        "fix note",
        "rewrite note",
        "append to note",
        "replace in note",
        "create note",
        "add note",
        "delete note",
        "remove note",
        "make this note",
    ];
    keywords.iter().any(|kw| q.contains(kw))
}

pub fn extract_json_object(text: &str) -> Option<Value> {
    let mut trimmed = text.trim();
    if trimmed.starts_with("```") {
        trimmed = trimmed.trim_matches('`').trim();
        if trimmed.len() >= 4 && trimmed[..4].eq_ignore_ascii_case("json") {
            trimmed = trimmed[4..].trim();
        }
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        if val.is_object() {
            return Some(val);
        }
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end > start {
        if let Ok(val) = serde_json::from_str::<Value>(&trimmed[start..=end]) {
            if val.is_object() {
                return Some(val);
            }
        }
    }
    None
}

/// Splits `<think>...</think>` blocks out of a model response into `(thinking, content)`.
pub fn extract_think_tags(input: &str) -> (String, String) {
    let mut thinking_parts: Vec<String> = Vec::new();
    let mut content_parts: Vec<String> = Vec::new();
    let mut rest = input;

    while let Some(open_idx) = rest.find("<think>") {
        let before = &rest[..open_idx];
        if !before.is_empty() {
            content_parts.push(before.to_string());
        }
        let after_open = &rest[open_idx + "<think>".len()..];
        if let Some(close_idx) = after_open.find("</think>") {
            let thought = after_open[..close_idx].trim();
            if !thought.is_empty() {
                thinking_parts.push(thought.to_string());
            }
            rest = &after_open[close_idx + "</think>".len()..];
        } else {
            let thought = after_open.trim();
            if !thought.is_empty() {
                thinking_parts.push(thought.to_string());
            }
            rest = "";
            break;
        }
    }

    if !rest.is_empty() {
        content_parts.push(rest.to_string());
    }

    (
        thinking_parts.join("\n\n").trim().to_string(),
        content_parts.join("").trim().to_string(),
    )
}

fn value_to_text(value: &Value) -> String {
    if let Some(s) = value.as_str() {
        s.to_string()
    } else if let Some(arr) = value.as_array() {
        arr.iter()
            .filter_map(|part| {
                part.get("text")
                    .and_then(|t| t.as_str())
                    .or_else(|| part.as_str())
            })
            .collect::<Vec<_>>()
            .join("")
    } else {
        String::new()
    }
}

/// Extracts `(content, thinking)` from an OpenAI-compatible choice object (delta or message).
pub fn extract_openai_choice_parts(choice: &Value) -> (String, String) {
    let container = choice
        .get("delta")
        .or_else(|| choice.get("message"))
        .unwrap_or(choice);

    let content = container
        .get("content")
        .map(value_to_text)
        .unwrap_or_default();

    let thinking = container
        .get("reasoning_content")
        .or_else(|| container.get("reasoning"))
        .or_else(|| container.get("reasoning_details"))
        .map(value_to_text)
        .unwrap_or_default();

    (content, thinking)
}

/// Builds Gemini `contents` guaranteeing alternating `user`/`model` roles starting with `user`.
pub fn normalize_gemini_contents(history: &[ChatMessage], query: &str) -> Vec<Value> {
    let mut normalized: Vec<(String, String)> = Vec::new();
    for msg in history
        .iter()
        .rev()
        .take(10)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
    {
        let text = msg.content.trim();
        if text.is_empty() {
            continue;
        }
        let role = if msg.role == "assistant" || msg.role == "model" {
            "model"
        } else {
            "user"
        };
        if normalized.is_empty() && role == "model" {
            continue;
        }
        if let Some((last_role, last_text)) = normalized.last_mut() {
            if last_role == role {
                last_text.push_str("\n\n");
                last_text.push_str(text);
                continue;
            }
        }
        normalized.push((role.to_string(), text.to_string()));
    }

    let q = query.trim();
    if let Some((last_role, last_text)) = normalized.last_mut() {
        if last_role == "user" {
            last_text.push_str("\n\n");
            last_text.push_str(q);
        } else {
            normalized.push(("user".to_string(), q.to_string()));
        }
    } else {
        normalized.push(("user".to_string(), q.to_string()));
    }

    normalized
        .into_iter()
        .map(|(role, text)| json!({ "role": role, "parts": [{ "text": text }] }))
        .collect()
}

pub fn summarize_actions(actions: &[Value]) -> String {
    if actions.is_empty() {
        return "I reviewed your request, but I couldn't identify a safe note change.".to_string();
    }
    let mut parts = Vec::new();
    for action in actions.iter().take(3) {
        let action_type = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match action_type {
            "rename_note" => {
                let title = action.get("title").and_then(|v| v.as_str()).unwrap_or("");
                parts.push(format!("Renamed the note to \"{}\"", title));
            }
            "update_note" => parts.push("Updated the selected note content".to_string()),
            "create_note" => {
                let title = action
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Untitled");
                parts.push(format!("Created a new note titled \"{}\"", title));
            }
            "delete_note" => parts.push("Deleted the selected note".to_string()),
            _ => {}
        }
    }
    if parts.is_empty() {
        "I reviewed your request, but I couldn't identify a safe note change.".to_string()
    } else {
        format!("{}.", parts.join("; "))
    }
}

fn tokenize_query(query: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in query.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            current.push(ch);
        } else if !current.is_empty() {
            tokens.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

pub fn build_memory(
    notes: &[ChatNote],
    active_note_id: Option<&str>,
    query: &str,
    max_notes: usize,
    open_note_ids: &[String],
) -> String {
    if notes.is_empty() {
        return "No notes available.".to_string();
    }

    let query_tokens = tokenize_query(query);
    let open_set: HashSet<&str> = open_note_ids.iter().map(String::as_str).collect();
    let mut lines = Vec::new();
    lines.push(format!("Vault: {} notes", notes.len()));

    if !open_note_ids.is_empty() {
        let note_map: HashMap<&str, &ChatNote> = notes.iter().map(|n| (n.id.as_str(), n)).collect();
        let open_titles: Vec<&str> = open_note_ids
            .iter()
            .filter_map(|id| note_map.get(id.as_str()).map(|n| n.title.as_str()))
            .take(8)
            .collect();
        if !open_titles.is_empty() {
            lines.push(format!("Open notes: {}", open_titles.join(", ")));
        }
    }

    let mut ranked: Vec<(i64, &ChatNote)> = notes
        .iter()
        .map(|note| {
            let title_lower = note.title.to_lowercase();
            let content_lower = note.content.to_lowercase();
            let mut score: i64 = if active_note_id == Some(note.id.as_str()) {
                8
            } else {
                0
            };
            if open_set.contains(note.id.as_str()) {
                score += 5;
            }
            for token in &query_tokens {
                if title_lower.contains(token.as_str()) {
                    score += 6;
                }
                if content_lower.contains(token.as_str()) {
                    score += 3;
                }
            }
            score += note.content.matches("[[").count().min(6) as i64;
            (score, note)
        })
        .collect();

    ranked.sort_by_key(|b| std::cmp::Reverse(b.0));
    let limit = max_notes.max(3);
    lines.push("\nRelevant note memory:".to_string());
    for (_, note) in ranked.into_iter().take(limit) {
        let summary = note
            .content
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#'))
            .unwrap_or_else(|| note.content.trim());
        let clipped: String = summary.chars().take(180).collect();
        let active_tag = if active_note_id == Some(note.id.as_str()) {
            "[active] "
        } else {
            ""
        };
        lines.push(format!("- {}{}: {}", active_tag, note.title, clipped));
    }

    lines.push(format!("\nQuery: \"{}\"", query));
    lines.join("\n")
}

fn build_edit_prompt(system_prompt: &str, memory: &str, query: &str) -> String {
    format!(
        "{}\n\n{}\n\nThe user is asking to modify notes. Respond ONLY with valid JSON matching:\n\
         {{\"summary\": \"short explanation\", \"actions\": [{{\"type\": \"create_note\"|\"update_note\"|\"rename_note\"|\"delete_note\", \"noteId\": \"optional id\", \"title\": \"optional title\", \"content\": \"optional markdown\"}}]}}\n\
         User request: {}",
        system_prompt, memory, query
    )
}

async fn call_ollama_tags(ollama_url: &str) -> Result<Vec<String>, String> {
    let client = http_client(2)?;
    let resp = client
        .get(format!("{}/api/tags", ollama_url))
        .send()
        .await
        .map_err(|e| format!("Failed to reach Ollama: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Ollama returned HTTP {}", resp.status()));
    }
    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Ollama response: {}", e))?;
    let models = data
        .get("models")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("name").and_then(|n| n.as_str()).map(String::from))
                .collect()
        })
        .unwrap_or_default();
    Ok(models)
}

async fn call_openai_compatible(
    provider: &str,
    api_key: &str,
    api_base_url: Option<&str>,
    model: &str,
    messages: &[Value],
    temperature: f64,
    stream_to: Option<&Channel<ChatStreamEvent>>,
) -> Result<(String, String), String> {
    let endpoint = resolve_openai_base_url(provider, api_base_url)?;
    let selected_model = if !model.trim().is_empty() {
        model.trim()
    } else if provider == "openai" {
        "gpt-4o-mini"
    } else {
        return Err("Model is required for openai-compatible provider".to_string());
    };

    let should_stream = stream_to.is_some();
    let client = http_client(180)?;

    let mut payload = json!({
        "model": selected_model,
        "messages": messages,
        "temperature": temperature,
        "stream": should_stream,
    });

    let mut resp = client
        .post(&endpoint)
        .bearer_auth(api_key)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Provider request failed: {}", e))?;

    // Retry once without temperature if a reasoning model rejects custom temperature.
    if resp.status().as_u16() == 400 {
        let detail = resp.text().await.unwrap_or_default();
        if detail.to_lowercase().contains("temperature") {
            if let Some(obj) = payload.as_object_mut() {
                obj.remove("temperature");
            }
            resp = client
                .post(&endpoint)
                .bearer_auth(api_key)
                .json(&payload)
                .send()
                .await
                .map_err(|e| format!("Provider request failed: {}", e))?;
        } else {
            let clipped: String = detail.chars().take(500).collect();
            return Err(format!("Provider API error (400 Bad Request): {}", clipped));
        }
    }

    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp.text().await.unwrap_or_default();
        let clipped: String = detail.chars().take(500).collect();
        return Err(format!("Provider API error ({}): {}", status, clipped));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    if should_stream && content_type.contains("text/event-stream") {
        let channel = stream_to.expect("checked should_stream");
        let mut full_content = String::new();
        let mut full_thinking = String::new();
        let mut finish_reason: Option<String> = None;
        let mut buffer = String::new();
        let mut stream = resp.bytes_stream();

        while let Some(chunk_res) = stream.next().await {
            let bytes = chunk_res.map_err(|e| format!("Provider stream error: {}", e))?;
            buffer.push_str(&String::from_utf8_lossy(&bytes));
            while let Some(pos) = buffer.find('\n') {
                let line = buffer[..pos].trim().to_string();
                buffer.drain(..=pos);
                if line.is_empty() || !line.starts_with("data:") {
                    continue;
                }
                let data_str = line["data:".len()..].trim();
                if data_str == "[DONE]" {
                    break;
                }
                if let Ok(parsed) = serde_json::from_str::<Value>(data_str) {
                    if let Some(err_obj) = parsed.get("error") {
                        let msg = err_obj
                            .get("message")
                            .and_then(|m| m.as_str())
                            .unwrap_or("Provider stream error");
                        return Err(msg.to_string());
                    }
                    if let Some(choice) = parsed.get("choices").and_then(|c| c.get(0)) {
                        if let Some(fr) = choice.get("finish_reason").and_then(|v| v.as_str()) {
                            finish_reason = Some(fr.to_string());
                        }
                        let (delta_content, delta_thinking) = extract_openai_choice_parts(choice);
                        if !delta_thinking.is_empty() {
                            full_thinking.push_str(&delta_thinking);
                            let _ = channel.send(ChatStreamEvent::Thinking {
                                content: delta_thinking,
                            });
                        }
                        if !delta_content.is_empty() {
                            full_content.push_str(&delta_content);
                            let _ = channel.send(ChatStreamEvent::Chunk {
                                content: delta_content,
                            });
                        }
                    }
                }
            }
        }

        if !buffer.trim().is_empty() {
            let line = buffer.trim();
            if let Some(data_str) = line.strip_prefix("data:").map(str::trim) {
                if data_str != "[DONE]" {
                    if let Ok(parsed) = serde_json::from_str::<Value>(data_str) {
                        if let Some(choice) = parsed.get("choices").and_then(|c| c.get(0)) {
                            let (delta_content, delta_thinking) =
                                extract_openai_choice_parts(choice);
                            if !delta_thinking.is_empty() {
                                full_thinking.push_str(&delta_thinking);
                                let _ = channel.send(ChatStreamEvent::Thinking {
                                    content: delta_thinking,
                                });
                            }
                            if !delta_content.is_empty() {
                                full_content.push_str(&delta_content);
                                let _ = channel.send(ChatStreamEvent::Chunk {
                                    content: delta_content,
                                });
                            }
                        }
                    }
                }
            }
        }

        if full_thinking.is_empty() && full_content.contains("<think>") {
            let (tag_thinking, clean_content) = extract_think_tags(&full_content);
            return Ok((clean_content, tag_thinking));
        }

        if full_content.trim().is_empty() && full_thinking.trim().is_empty() {
            // Some reasoning/VL models (e.g. NVIDIA NIM Nemotron) occasionally close SSE
            // without emitting text; retry once with stream: false.
            let mut fallback_payload = payload.clone();
            if let Some(obj) = fallback_payload.as_object_mut() {
                obj.insert("stream".to_string(), json!(false));
            }
            if let Ok(fallback_resp) = client
                .post(&endpoint)
                .bearer_auth(api_key)
                .json(&fallback_payload)
                .send()
                .await
            {
                if fallback_resp.status().is_success() {
                    if let Ok(body_text) = fallback_resp.text().await {
                        if let Ok(data) = serde_json::from_str::<Value>(&body_text) {
                            if let Some(choice) = data.get("choices").and_then(|c| c.get(0)) {
                                let (raw_c, mut raw_t) = extract_openai_choice_parts(choice);
                                let mut c = raw_c;
                                if raw_t.is_empty() && c.contains("<think>") {
                                    let (tag_t, clean_c) = extract_think_tags(&c);
                                    raw_t = tag_t;
                                    c = clean_c;
                                }
                                if !c.trim().is_empty() || !raw_t.trim().is_empty() {
                                    if !raw_t.is_empty() {
                                        let _ = channel.send(ChatStreamEvent::Thinking {
                                            content: raw_t.clone(),
                                        });
                                    }
                                    if !c.is_empty() {
                                        let _ = channel.send(ChatStreamEvent::Chunk {
                                            content: c.clone(),
                                        });
                                    }
                                    return Ok((c, raw_t));
                                }
                                if let Some(fr) =
                                    choice.get("finish_reason").and_then(|v| v.as_str())
                                {
                                    finish_reason = Some(fr.to_string());
                                }
                            }
                        }
                    }
                }
            }
            if let Some(fr) = finish_reason {
                return Err(format!(
                    "Provider returned an empty response (finish_reason: {}).",
                    fr
                ));
            }
            return Err("Provider returned an empty response.".to_string());
        }

        return Ok((full_content, full_thinking));
    }

    let body_text = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read provider response: {}", e))?;
    let data: Value =
        serde_json::from_str(&body_text).map_err(|e| format!("Invalid provider JSON: {}", e))?;

    if let Some(err_obj) = data.get("error") {
        let msg = err_obj
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("Provider API error");
        return Err(msg.to_string());
    }

    let choice = data
        .get("choices")
        .and_then(|c| c.get(0))
        .ok_or_else(|| "Provider API returned no choices".to_string())?;
    let finish_reason = choice
        .get("finish_reason")
        .and_then(|v| v.as_str())
        .map(String::from);

    let (raw_content, mut thinking) = extract_openai_choice_parts(choice);
    let mut content = raw_content;

    if thinking.is_empty() && content.contains("<think>") {
        let (tag_thinking, clean_content) = extract_think_tags(&content);
        thinking = tag_thinking;
        content = clean_content;
    }

    if let Some(channel) = stream_to {
        if !thinking.is_empty() {
            let _ = channel.send(ChatStreamEvent::Thinking {
                content: thinking.clone(),
            });
        }
        if !content.is_empty() {
            let _ = channel.send(ChatStreamEvent::Chunk {
                content: content.clone(),
            });
        }
    }

    if content.trim().is_empty() && thinking.trim().is_empty() {
        if let Some(fr) = finish_reason {
            return Err(format!(
                "Provider returned an empty response (finish_reason: {}).",
                fr
            ));
        }
        return Err("Provider returned an empty response.".to_string());
    }

    Ok((content, thinking))
}

fn extract_gemini_parts(data: &Value) -> (String, String, Option<String>) {
    let block_reason = data
        .get("promptFeedback")
        .and_then(|p| p.get("blockReason"))
        .and_then(|b| b.as_str())
        .map(String::from);

    let candidate = data.get("candidates").and_then(|c| c.get(0));
    let finish_reason = candidate
        .and_then(|c| c.get("finishReason"))
        .and_then(|r| r.as_str())
        .map(String::from);

    let mut content = String::new();
    let mut thinking = String::new();

    if let Some(parts) = candidate
        .and_then(|c| c.get("content"))
        .and_then(|c| c.get("parts"))
        .and_then(|p| p.as_array())
    {
        for part in parts {
            let text = part.get("text").and_then(|t| t.as_str()).unwrap_or("");
            if text.is_empty() {
                continue;
            }
            let is_thought = part
                .get("thought")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if is_thought {
                thinking.push_str(text);
            } else {
                content.push_str(text);
            }
        }
    }

    let reason = block_reason.or(finish_reason);
    (content, thinking, reason)
}

async fn call_gemini(
    api_key: &str,
    model: &str,
    system_content: &str,
    history: &[ChatMessage],
    query: &str,
    temperature: f64,
    stream_to: Option<&Channel<ChatStreamEvent>>,
) -> Result<(String, String), String> {
    let selected_model = if model.trim().is_empty() {
        DEFAULT_GEMINI_MODEL
    } else {
        model.trim()
    };

    let should_stream = stream_to.is_some();
    let endpoint = if should_stream {
        format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:streamGenerateContent?alt=sse",
            selected_model
        )
    } else {
        format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            selected_model
        )
    };

    let contents = normalize_gemini_contents(history, query);

    let client = http_client(180)?;
    let resp = client
        .post(endpoint)
        .header("x-goog-api-key", api_key)
        .json(&json!({
            "systemInstruction": { "parts": [{ "text": system_content }] },
            "contents": contents,
            "generationConfig": {
                "temperature": temperature,
            }
        }))
        .send()
        .await
        .map_err(|e| format!("Gemini request failed: {}", e.without_url()))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp.text().await.unwrap_or_default();
        let clipped: String = detail.chars().take(500).collect();
        return Err(format!("Gemini API error ({}): {}", status, clipped));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    if should_stream && content_type.contains("text/event-stream") {
        let channel = stream_to.expect("checked should_stream");
        let mut full_content = String::new();
        let mut full_thinking = String::new();
        let mut last_reason: Option<String> = None;
        let mut buffer = String::new();
        let mut stream = resp.bytes_stream();

        while let Some(chunk_res) = stream.next().await {
            let bytes = chunk_res.map_err(|e| format!("Gemini stream error: {}", e))?;
            buffer.push_str(&String::from_utf8_lossy(&bytes));
            while let Some(pos) = buffer.find('\n') {
                let line = buffer[..pos].trim().to_string();
                buffer.drain(..=pos);
                if line.is_empty() || !line.starts_with("data:") {
                    continue;
                }
                let data_str = line["data:".len()..].trim();
                if data_str == "[DONE]" {
                    break;
                }
                if let Ok(parsed) = serde_json::from_str::<Value>(data_str) {
                    let (delta_content, delta_thinking, reason) = extract_gemini_parts(&parsed);
                    if reason.is_some() {
                        last_reason = reason;
                    }
                    if !delta_thinking.is_empty() {
                        full_thinking.push_str(&delta_thinking);
                        let _ = channel.send(ChatStreamEvent::Thinking {
                            content: delta_thinking,
                        });
                    }
                    if !delta_content.is_empty() {
                        full_content.push_str(&delta_content);
                        let _ = channel.send(ChatStreamEvent::Chunk {
                            content: delta_content,
                        });
                    }
                }
            }
        }

        if full_content.trim().is_empty() && full_thinking.trim().is_empty() {
            if let Some(reason) = last_reason {
                return Err(format!(
                    "Gemini API returned an empty response (reason: {}).",
                    reason
                ));
            }
            return Err("Gemini API returned an empty response.".to_string());
        }

        return Ok((full_content, full_thinking));
    }

    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Gemini JSON: {}", e))?;
    let (content, thinking, reason) = extract_gemini_parts(&data);

    if let Some(channel) = stream_to {
        if !thinking.is_empty() {
            let _ = channel.send(ChatStreamEvent::Thinking {
                content: thinking.clone(),
            });
        }
        if !content.is_empty() {
            let _ = channel.send(ChatStreamEvent::Chunk {
                content: content.clone(),
            });
        }
    }

    if content.trim().is_empty() && thinking.trim().is_empty() {
        if let Some(r) = reason {
            return Err(format!(
                "Gemini API returned an empty response (reason: {}).",
                r
            ));
        }
        return Err("Gemini API returned no candidates".to_string());
    }

    Ok((content, thinking))
}

async fn call_ollama_chat(
    ollama_url: &str,
    model: &str,
    messages: &[Value],
    temperature: f64,
    stream_to: Option<&Channel<ChatStreamEvent>>,
) -> Result<(String, String), String> {
    let should_stream = stream_to.is_some();
    let client = http_client(180)?;
    let resp = client
        .post(format!("{}/api/chat", ollama_url))
        .json(&json!({
            "model": model,
            "messages": messages,
            "stream": should_stream,
            "options": {
                "temperature": temperature,
                "num_ctx": 8192,
                "top_p": 0.9,
            }
        }))
        .send()
        .await
        .map_err(|e| format!("Ollama request failed: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        let err_msg = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
            .unwrap_or_else(|| format!("Ollama error ({})", status));
        if err_msg.to_lowercase().contains("not found") {
            return Err(format!(
                "Model \"{}\" not found. Run: `ollama pull {}`",
                model, model
            ));
        }
        return Err(err_msg);
    }

    if let Some(channel) = stream_to {
        let mut full_content = String::new();
        let mut full_thinking = String::new();
        let mut buffer = String::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk_res) = stream.next().await {
            let bytes = chunk_res.map_err(|e| format!("Ollama stream error: {}", e))?;
            buffer.push_str(&String::from_utf8_lossy(&bytes));
            while let Some(pos) = buffer.find('\n') {
                let line = buffer[..pos].trim().to_string();
                buffer.drain(..=pos);
                if line.is_empty() {
                    continue;
                }
                if let Ok(data) = serde_json::from_str::<Value>(&line) {
                    if let Some(thought) = data
                        .get("message")
                        .and_then(|m| m.get("thinking"))
                        .and_then(|c| c.as_str())
                    {
                        if !thought.is_empty() {
                            full_thinking.push_str(thought);
                            let _ = channel.send(ChatStreamEvent::Thinking {
                                content: thought.to_string(),
                            });
                        }
                    }
                    if let Some(token) = data
                        .get("message")
                        .and_then(|m| m.get("content"))
                        .and_then(|c| c.as_str())
                    {
                        if !token.is_empty() {
                            full_content.push_str(token);
                            let _ = channel.send(ChatStreamEvent::Chunk {
                                content: token.to_string(),
                            });
                        }
                    }
                }
            }
        }
        if !buffer.trim().is_empty() {
            if let Ok(data) = serde_json::from_str::<Value>(buffer.trim()) {
                if let Some(thought) = data
                    .get("message")
                    .and_then(|m| m.get("thinking"))
                    .and_then(|c| c.as_str())
                {
                    if !thought.is_empty() {
                        full_thinking.push_str(thought);
                        let _ = channel.send(ChatStreamEvent::Thinking {
                            content: thought.to_string(),
                        });
                    }
                }
                if let Some(token) = data
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(|c| c.as_str())
                {
                    if !token.is_empty() {
                        full_content.push_str(token);
                        let _ = channel.send(ChatStreamEvent::Chunk {
                            content: token.to_string(),
                        });
                    }
                }
            }
        }
        if full_thinking.is_empty() && full_content.contains("<think>") {
            let (tag_thinking, clean_content) = extract_think_tags(&full_content);
            return Ok((clean_content, tag_thinking));
        }
        return Ok((full_content, full_thinking));
    }

    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Ollama response: {}", e))?;
    let mut content = data
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_string();
    let mut thinking = data
        .get("message")
        .and_then(|m| m.get("thinking"))
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_string();
    if thinking.is_empty() && content.contains("<think>") {
        let (tag_thinking, clean_content) = extract_think_tags(&content);
        thinking = tag_thinking;
        content = clean_content;
    }
    Ok((content, thinking))
}

/// Checks local Ollama connectivity and returns available models.
#[tauri::command]
pub async fn ai_status(ollama_url: Option<String>) -> AgentStatus {
    let url = normalize_ollama_url(ollama_url.as_deref());
    match call_ollama_tags(&url).await {
        Ok(models) => AgentStatus {
            status: "connected".to_string(),
            models,
            agent: "flint-rust".to_string(),
        },
        Err(_) => AgentStatus {
            status: "disconnected".to_string(),
            models: Vec::new(),
            agent: "flint-rust".to_string(),
        },
    }
}

/// Lists available models for the configured AI provider.
#[tauri::command]
pub async fn ai_models(
    provider: Option<String>,
    ollama_url: Option<String>,
    api_key: Option<String>,
    api_base_url: Option<String>,
) -> Result<Vec<String>, String> {
    let prov = provider
        .unwrap_or_else(|| "ollama".to_string())
        .trim()
        .to_lowercase();

    if prov == "ollama" || prov.is_empty() {
        let url = normalize_ollama_url(ollama_url.as_deref());
        return Ok(call_ollama_tags(&url).await.unwrap_or_default());
    }

    if prov == "gemini" {
        let key = api_key.unwrap_or_default();
        if key.trim().is_empty() {
            return Err("Gemini API key is required to list models".to_string());
        }
        let client = http_client(15)?;
        let resp = client
            .get("https://generativelanguage.googleapis.com/v1beta/models")
            .header("x-goog-api-key", key.trim())
            .send()
            .await
            .map_err(|e| format!("Failed to reach Gemini API: {}", e.without_url()))?;
        if !resp.status().is_success() {
            return Err(format!("Gemini API error ({})", resp.status()));
        }
        let data: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid Gemini models response: {}", e))?;
        let mut models: Vec<String> = data
            .get("models")
            .and_then(|m| m.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|m| {
                        m.get("supportedGenerationMethods")
                            .and_then(|s| s.as_array())
                            .map(|methods| {
                                methods
                                    .iter()
                                    .any(|v| v.as_str() == Some("generateContent"))
                            })
                            .unwrap_or(true)
                    })
                    .filter_map(|m| m.get("name").and_then(|n| n.as_str()))
                    .map(|name| name.strip_prefix("models/").unwrap_or(name).to_string())
                    .collect()
            })
            .unwrap_or_default();
        models.sort();
        return Ok(models);
    }

    if prov == "openai"
        || prov == "openrouter"
        || prov == "nvidia-nim"
        || prov == "openai-compatible"
    {
        let key = api_key.unwrap_or_default();
        if key.trim().is_empty() {
            return Err("API key is required to list models".to_string());
        }
        let base = resolve_provider_base_url(&prov, api_base_url.as_deref())?;
        let models_url = if base.ends_with("/chat/completions") {
            format!("{}/models", base.trim_end_matches("/chat/completions"))
        } else {
            format!("{}/models", base)
        };
        let client = http_client(15)?;
        let resp = client
            .get(models_url)
            .bearer_auth(key.trim())
            .send()
            .await
            .map_err(|e| format!("Failed to fetch models: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("Provider returned HTTP {}", resp.status()));
        }
        let data: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid models response: {}", e))?;
        let mut models: Vec<String> = data
            .get("data")
            .and_then(|d| d.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| m.get("id").and_then(|id| id.as_str()).map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        models.sort();
        return Ok(models);
    }

    Ok(Vec::new())
}

/// Executes an AI chat request against Ollama, OpenAI/compatible, or Gemini with streaming.
#[tauri::command]
pub async fn ai_chat(
    request: ChatRequest,
    on_event: Channel<ChatStreamEvent>,
) -> Result<ChatResponse, String> {
    let provider = request
        .settings
        .provider
        .as_deref()
        .unwrap_or("ollama")
        .trim()
        .to_lowercase();
    let model = request.settings.model.as_deref().unwrap_or("").trim();
    let ollama_url = normalize_ollama_url(request.settings.ollama_url.as_deref());
    let api_key = request.settings.api_key.as_deref().unwrap_or("").trim();
    let api_base_url = request.settings.api_base_url.as_deref();
    let temperature = request.settings.temperature.unwrap_or(0.7);
    let max_context = request.settings.max_context_notes.unwrap_or(10);
    let system_prompt =
        request.settings.system_prompt.as_deref().unwrap_or(
            "You are Flint AI, a helpful assistant with access to the user's note vault.",
        );

    let memory = match request
        .rag_context
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(rag) => rag.to_string(),
        None => build_memory(
            &request.notes,
            request.active_note_id.as_deref(),
            &request.query,
            max_context,
            &request.open_note_ids,
        ),
    };
    let edit_request = is_note_edit_request(&request.query);

    let mut resolved_model = model.to_string();
    if provider == "ollama" && resolved_model.is_empty() {
        let tags = call_ollama_tags(&ollama_url).await.unwrap_or_default();
        if let Some(first) = tags.into_iter().next() {
            resolved_model = first;
        } else {
            return Ok(ChatResponse {
                content: String::new(),
                thinking: None,
                used_ollama: false,
                actions: None,
                error: Some(format!(
                    "Cannot connect to Ollama at {} or no models are installed. Run `ollama serve` and pull a model (e.g. `ollama pull llama3.2`).",
                    ollama_url
                )),
            });
        }
    }
    let model = resolved_model.as_str();

    let active_title = request
        .active_note_id
        .as_deref()
        .and_then(|id| request.notes.iter().find(|n| n.id == id))
        .map(|n| n.title.as_str())
        .unwrap_or("None");

    let mut system_content = if edit_request {
        build_edit_prompt(system_prompt, &memory, &request.query)
    } else {
        format!(
            "{}\n\n{}\n\nAnswer helpfully and concisely using the vault context.",
            system_prompt, memory
        )
    };
    system_content.push_str(&format!("\n\nCurrent active note: \"{}\"", active_title));

    let mut messages = vec![json!({ "role": "system", "content": system_content })];
    for h in request
        .history
        .iter()
        .rev()
        .take(10)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
    {
        if !h.content.trim().is_empty() {
            messages.push(json!({ "role": h.role, "content": h.content }));
        }
    }
    messages.push(json!({ "role": "user", "content": request.query }));

    let stream_channel = if edit_request { None } else { Some(&on_event) };

    let provider_result: Result<(String, String), String> = match provider.as_str() {
        "ollama" => {
            let temp = if edit_request {
                temperature.min(0.3)
            } else {
                temperature
            };
            call_ollama_chat(&ollama_url, model, &messages, temp, stream_channel).await
        }
        "openai" | "openrouter" | "nvidia-nim" | "openai-compatible" => {
            if api_key.is_empty() {
                Err("Missing API key".to_string())
            } else {
                let temp = if edit_request {
                    temperature.min(0.3)
                } else {
                    temperature
                };
                call_openai_compatible(
                    &provider,
                    api_key,
                    api_base_url,
                    model,
                    &messages,
                    temp,
                    stream_channel,
                )
                .await
            }
        }
        "gemini" => {
            if api_key.is_empty() {
                Err("Missing API key".to_string())
            } else {
                let temp = if edit_request {
                    temperature.min(0.3)
                } else {
                    temperature
                };
                call_gemini(
                    api_key,
                    model,
                    &system_content,
                    &request.history,
                    &request.query,
                    temp,
                    stream_channel,
                )
                .await
            }
        }
        other => Err(format!("Unsupported provider: {}", other)),
    };

    match provider_result {
        Ok((raw_text, raw_thinking)) => {
            let thinking_trimmed = raw_thinking.trim().to_string();
            let thinking_opt = if thinking_trimmed.is_empty() {
                None
            } else {
                Some(thinking_trimmed)
            };

            if edit_request {
                let payload = extract_json_object(&raw_text);
                let actions = payload
                    .as_ref()
                    .and_then(|v| v.get("actions"))
                    .and_then(|a| a.as_array())
                    .cloned()
                    .unwrap_or_default();
                let mut summary = payload
                    .as_ref()
                    .and_then(|v| v.get("summary"))
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .to_string();
                if summary.is_empty() {
                    summary = summarize_actions(&actions);
                }
                if !actions.is_empty() {
                    let plural = if actions.len() == 1 { "" } else { "s" };
                    summary.push_str(&format!("\n\nApplied {} change{}.", actions.len(), plural));
                }
                Ok(ChatResponse {
                    content: summary,
                    thinking: thinking_opt,
                    used_ollama: true,
                    actions: Some(actions),
                    error: None,
                })
            } else {
                let trimmed = raw_text.trim().to_string();
                if trimmed.is_empty() && thinking_opt.is_none() {
                    Ok(ChatResponse {
                        content: String::new(),
                        thinking: None,
                        used_ollama: false,
                        actions: None,
                        error: Some("Provider returned an empty response.".to_string()),
                    })
                } else if trimmed.is_empty() {
                    // Model only returned reasoning/thinking; surface it as the answer
                    // instead of leaving an empty bubble.
                    Ok(ChatResponse {
                        content: thinking_opt.unwrap_or_default(),
                        thinking: None,
                        used_ollama: true,
                        actions: None,
                        error: None,
                    })
                } else {
                    Ok(ChatResponse {
                        content: trimmed,
                        thinking: thinking_opt,
                        used_ollama: true,
                        actions: None,
                        error: None,
                    })
                }
            }
        }
        Err(err) => Ok(ChatResponse {
            content: String::new(),
            thinking: None,
            used_ollama: false,
            actions: None,
            error: Some(err),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_openai_urls() {
        assert_eq!(
            resolve_openai_base_url("openai", None).unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_openai_base_url("openrouter", None).unwrap(),
            "https://openrouter.ai/api/v1/chat/completions"
        );
        assert_eq!(
            resolve_openai_base_url("nvidia-nim", None).unwrap(),
            "https://integrate.api.nvidia.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_openai_base_url("openai-compatible", Some("http://localhost:8080/v1/"))
                .unwrap(),
            "http://localhost:8080/v1/chat/completions"
        );
        assert_eq!(
            resolve_openai_base_url(
                "openai-compatible",
                Some("http://localhost:8080/v1/chat/completions")
            )
            .unwrap(),
            "http://localhost:8080/v1/chat/completions"
        );
        assert!(resolve_openai_base_url("openai-compatible", None).is_err());
    }

    #[test]
    fn extracts_json_from_fenced_and_raw_output() {
        let fenced = "```json\n{\"summary\": \"Renamed\", \"actions\": [{\"type\": \"rename_note\", \"title\": \"New\"}]}\n```";
        let parsed = extract_json_object(fenced).expect("fenced json");
        assert_eq!(parsed["summary"], "Renamed");

        let noisy = "Sure! Here is the plan:\n{\"summary\": \"Done\", \"actions\": []}\nThanks!";
        let parsed_noisy = extract_json_object(noisy).expect("embedded json");
        assert_eq!(parsed_noisy["summary"], "Done");
    }

    #[test]
    fn extracts_think_tags_cleanly() {
        let raw = "<think>Step 1: check note\nStep 2: summarize</think>\nHere is the answer.";
        let (thinking, content) = extract_think_tags(raw);
        assert_eq!(thinking, "Step 1: check note\nStep 2: summarize");
        assert_eq!(content, "Here is the answer.");

        let unclosed = "<think>Still thinking";
        let (t2, c2) = extract_think_tags(unclosed);
        assert_eq!(t2, "Still thinking");
        assert_eq!(c2, "");

        let plain = "No tags here";
        let (t3, c3) = extract_think_tags(plain);
        assert_eq!(t3, "");
        assert_eq!(c3, "No tags here");
    }

    #[test]
    fn extracts_openai_reasoning_and_content() {
        let delta = json!({
            "delta": {
                "reasoning_content": "Let me think",
                "content": "Final answer"
            }
        });
        let (content, thinking) = extract_openai_choice_parts(&delta);
        assert_eq!(content, "Final answer");
        assert_eq!(thinking, "Let me think");

        let message = json!({
            "message": {
                "reasoning": "Alternate reasoning key",
                "content": null
            }
        });
        let (c2, t2) = extract_openai_choice_parts(&message);
        assert_eq!(c2, "");
        assert_eq!(t2, "Alternate reasoning key");
    }

    #[test]
    fn normalizes_gemini_alternating_history() {
        let history = vec![
            ChatMessage {
                role: "assistant".to_string(),
                content: "Orphan model message".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "First".to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: "Second".to_string(),
            },
            ChatMessage {
                role: "assistant".to_string(),
                content: "Reply".to_string(),
            },
        ];
        let contents = normalize_gemini_contents(&history, "Follow up");
        assert_eq!(contents.len(), 3);
        assert_eq!(contents[0]["role"], "user");
        assert_eq!(contents[0]["parts"][0]["text"], "First\n\nSecond");
        assert_eq!(contents[1]["role"], "model");
        assert_eq!(contents[2]["role"], "user");
        assert_eq!(contents[2]["parts"][0]["text"], "Follow up");
    }

    #[test]
    fn serializes_chat_request_and_response_camel_case() {
        let req_json = json!({
            "query": "Summarize",
            "notes": [{"id": "n1", "title": "Intro", "content": "Hello world"}],
            "activeNoteId": "n1",
            "settings": {
                "provider": "ollama",
                "model": "llama3.2",
                "ollamaUrl": "http://127.0.0.1:11434",
                "temperature": 0.5,
                "maxContextNotes": 5
            },
            "history": [],
            "openNoteIds": ["n1"],
            "ragContext": "Retrieved note snippet"
        });
        let req: ChatRequest = serde_json::from_value(req_json).expect("deserialize ChatRequest");
        assert_eq!(req.active_note_id.as_deref(), Some("n1"));
        assert_eq!(req.rag_context.as_deref(), Some("Retrieved note snippet"));

        let resp = ChatResponse {
            content: "Ok".to_string(),
            thinking: Some("Reasoning".to_string()),
            used_ollama: true,
            actions: None,
            error: None,
        };
        let serialized = serde_json::to_value(&resp).expect("serialize ChatResponse");
        assert_eq!(serialized["usedOllama"], true);
        assert_eq!(serialized["thinking"], "Reasoning");
        assert!(serialized.get("actions").is_none());
    }

    #[tokio::test]
    async fn openrouter_and_nvidia_nim_route_through_openai_arm() {
        for provider in ["openrouter", "nvidia-nim"] {
            let req = ChatRequest {
                query: "Hello".to_string(),
                notes: vec![ChatNote {
                    id: "n1".to_string(),
                    title: "Note".to_string(),
                    content: "Content".to_string(),
                }],
                active_note_id: Some("n1".to_string()),
                settings: ChatSettings {
                    provider: Some(provider.to_string()),
                    model: Some("test-model".to_string()),
                    ollama_url: None,
                    api_key: None,
                    api_base_url: None,
                    max_output_tokens: None,
                    temperature: Some(0.5),
                    max_context_notes: Some(4),
                    system_prompt: None,
                },
                history: vec![],
                open_note_ids: vec!["n1".to_string()],
                rag_context: None,
            };
            let tx = tauri::ipc::Channel::new(|_| Ok(()));
            let res = ai_chat(req, tx).await.expect("ai_chat result");
            assert_eq!(res.error.as_deref(), Some("Missing API key"));
            assert!(res.content.is_empty());
            assert!(!res.used_ollama);
        }
    }
}
