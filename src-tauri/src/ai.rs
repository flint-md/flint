use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tauri::ipc::Channel;

const DEFAULT_OLLAMA_URL: &str = "http://127.0.0.1:11434";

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
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatResponse {
    pub content: String,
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

fn concise_note_reply(
    notes: &[ChatNote],
    query: &str,
    active_note_id: Option<&str>,
    memory: &str,
) -> String {
    if notes.is_empty() {
        return "Your vault has no notes yet. Create a note first and I can help summarize or edit it."
            .to_string();
    }
    let active = active_note_id.and_then(|id| notes.iter().find(|n| n.id == id));
    let q = query.to_lowercase();
    if q.contains("summary") || q.contains("summarize") {
        if let Some(note) = active {
            let preview: String = note.content.chars().take(280).collect();
            return format!(
                "Summary of \"{}\":\n\n{}",
                note.title,
                if preview.is_empty() {
                    "(empty note)"
                } else {
                    &preview
                }
            );
        }
    }
    let titles: Vec<&str> = notes.iter().take(5).map(|n| n.title.as_str()).collect();
    format!(
        "Vault has {} notes ({}).\n\n{}",
        notes.len(),
        titles.join(", "),
        memory.lines().take(8).collect::<Vec<_>>().join("\n")
    )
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
    max_tokens: u32,
) -> Result<String, String> {
    let endpoint = resolve_openai_base_url(provider, api_base_url)?;
    let selected_model = if !model.trim().is_empty() {
        model.trim()
    } else if provider == "openai" {
        "gpt-4o-mini"
    } else {
        return Err("Model is required for openai-compatible provider".to_string());
    };

    let client = http_client(120)?;
    let resp = client
        .post(endpoint)
        .bearer_auth(api_key)
        .json(&json!({
            "model": selected_model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens.max(32),
        }))
        .send()
        .await
        .map_err(|e| format!("Provider request failed: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp.text().await.unwrap_or_default();
        let clipped: String = detail.chars().take(500).collect();
        return Err(format!("Provider API error ({}): {}", status, clipped));
    }

    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid provider JSON: {}", e))?;
    let content = data
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .ok_or_else(|| "Provider API returned no choices".to_string())?;

    if let Some(s) = content.as_str() {
        Ok(s.to_string())
    } else if let Some(arr) = content.as_array() {
        let joined = arr
            .iter()
            .filter_map(|part| part.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("\n");
        Ok(joined)
    } else {
        Ok(String::new())
    }
}

async fn call_gemini(
    api_key: &str,
    model: &str,
    system_content: &str,
    history: &[ChatMessage],
    query: &str,
    temperature: f64,
    max_tokens: u32,
) -> Result<String, String> {
    let selected_model = if model.trim().is_empty() {
        "gemini-1.5-flash"
    } else {
        model.trim()
    };
    let endpoint = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
        selected_model, api_key
    );

    let mut contents: Vec<Value> = history
        .iter()
        .rev()
        .take(10)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .filter(|h| !h.content.is_empty())
        .map(|h| {
            let role = if h.role == "assistant" {
                "model"
            } else {
                "user"
            };
            json!({ "role": role, "parts": [{ "text": h.content }] })
        })
        .collect();
    contents.push(json!({ "role": "user", "parts": [{ "text": query }] }));

    let client = http_client(120)?;
    let resp = client
        .post(endpoint)
        .json(&json!({
            "systemInstruction": { "parts": [{ "text": system_content }] },
            "contents": contents,
            "generationConfig": {
                "temperature": temperature,
                "maxOutputTokens": max_tokens.max(32),
            }
        }))
        .send()
        .await
        .map_err(|e| format!("Gemini request failed: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp.text().await.unwrap_or_default();
        let clipped: String = detail.chars().take(500).collect();
        return Err(format!("Gemini API error ({}): {}", status, clipped));
    }

    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Gemini JSON: {}", e))?;
    let parts = data
        .get("candidates")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("content"))
        .and_then(|c| c.get("parts"))
        .and_then(|p| p.as_array())
        .ok_or_else(|| "Gemini API returned no candidates".to_string())?;

    let text = parts
        .iter()
        .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
        .collect::<Vec<_>>()
        .join("\n");
    Ok(text)
}

async fn call_ollama_chat(
    ollama_url: &str,
    model: &str,
    messages: &[Value],
    temperature: f64,
    max_tokens: u32,
    stream_to: Option<&Channel<ChatStreamEvent>>,
) -> Result<String, String> {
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
                "num_predict": max_tokens.max(32),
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
        return Ok(full_content);
    }

    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Ollama response: {}", e))?;
    Ok(data
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_string())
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
            .get(format!(
                "https://generativelanguage.googleapis.com/v1beta/models?key={}",
                key.trim()
            ))
            .send()
            .await
            .map_err(|e| format!("Failed to reach Gemini API: {}", e))?;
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

/// Executes an AI chat request against Ollama (streaming), OpenAI/compatible, Gemini, or built-in fallback.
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
    let max_output_tokens = request.settings.max_output_tokens.unwrap_or(180);
    let temperature = request.settings.temperature.unwrap_or(0.7);
    let max_context = request.settings.max_context_notes.unwrap_or(10);
    let system_prompt =
        request.settings.system_prompt.as_deref().unwrap_or(
            "You are Flint AI, a helpful assistant with access to the user's note vault.",
        );

    let memory = build_memory(
        &request.notes,
        request.active_note_id.as_deref(),
        &request.query,
        max_context,
        &request.open_note_ids,
    );
    let edit_request = is_note_edit_request(&request.query);

    let mut resolved_model = model.to_string();
    if provider == "ollama" && resolved_model.is_empty() {
        let tags = call_ollama_tags(&ollama_url).await.unwrap_or_default();
        if let Some(first) = tags.into_iter().next() {
            resolved_model = first;
        } else {
            return Ok(ChatResponse {
                content: String::new(),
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
            "{}\n\n{}\n\nAnswer concisely using the vault context.",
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
        messages.push(json!({ "role": h.role, "content": h.content }));
    }
    messages.push(json!({ "role": "user", "content": request.query }));

    let provider_result: Result<String, String> = match provider.as_str() {
        "ollama" => {
            let temp = if edit_request {
                temperature.min(0.3)
            } else {
                temperature
            };
            let stream_channel = if edit_request { None } else { Some(&on_event) };
            call_ollama_chat(
                &ollama_url,
                model,
                &messages,
                temp,
                max_output_tokens,
                stream_channel,
            )
            .await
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
                    max_output_tokens,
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
                    max_output_tokens,
                )
                .await
            }
        }
        other => Err(format!("Unsupported provider: {}", other)),
    };

    match provider_result {
        Ok(raw_text) => {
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
                    used_ollama: true,
                    actions: Some(actions),
                    error: None,
                })
            } else {
                let trimmed = raw_text.trim().to_string();
                let content = if trimmed.is_empty() {
                    concise_note_reply(
                        &request.notes,
                        &request.query,
                        request.active_note_id.as_deref(),
                        &memory,
                    )
                } else {
                    trimmed
                };
                Ok(ChatResponse {
                    content,
                    used_ollama: true,
                    actions: None,
                    error: None,
                })
            }
        }
        Err(err) => {
            let mut fallback = concise_note_reply(
                &request.notes,
                &request.query,
                request.active_note_id.as_deref(),
                &memory,
            );
            fallback.push_str(&format!("\n\n*Provider request failed: {}*", err));
            Ok(ChatResponse {
                content: fallback,
                used_ollama: false,
                actions: if edit_request { Some(Vec::new()) } else { None },
                error: Some(err),
            })
        }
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
    fn serializes_chat_request_and_response_camel_case() {
        let req_json = json!({
            "query": "Summarize",
            "notes": [{"id": "n1", "title": "Intro", "content": "Hello world"}],
            "activeNoteId": "n1",
            "settings": {
                "provider": "ollama",
                "model": "llama3.2",
                "ollamaUrl": "http://127.0.0.1:11434",
                "maxOutputTokens": 256,
                "temperature": 0.5,
                "maxContextNotes": 5
            },
            "history": [],
            "openNoteIds": ["n1"]
        });
        let req: ChatRequest = serde_json::from_value(req_json).expect("deserialize ChatRequest");
        assert_eq!(req.active_note_id.as_deref(), Some("n1"));
        assert_eq!(req.settings.max_output_tokens, Some(256));

        let resp = ChatResponse {
            content: "Ok".to_string(),
            used_ollama: true,
            actions: None,
            error: None,
        };
        let serialized = serde_json::to_value(&resp).expect("serialize ChatResponse");
        assert_eq!(serialized["usedOllama"], true);
        assert!(serialized.get("actions").is_none());
    }
}
