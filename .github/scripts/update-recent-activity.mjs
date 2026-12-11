import { readFile, writeFile } from "node:fs/promises";

const START = "<!-- recent-activity:start -->";
const END = "<!-- recent-activity:end -->";
const MAX_ITEMS = 6;
const dateInIndia = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Asia/Kolkata",
});

function markdownTitle(title) {
  return Array.from(title.replace(/[\s\u0000-\u001f\u007f]+/gu, " ").trim())
    .slice(0, 120)
    .join("")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\\\x60*_{}\[\]()|!#~]/g, "\\$&");
}

function entryFromEvent(event, owner) {
  const repo = event.repo?.name;
  if (event.public === false ||
      !/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo ?? "") ||
      repo.split("/")[0].toLowerCase() === owner.toLowerCase()) {
    return null;
  }

  const payload = event.payload ?? {};
  let label;
  let kind;
  let item;
  switch (event.type) {
    case "PullRequestEvent":
      kind = "pull";
      item = payload.pull_request;
      if (payload.action === "merged" || (payload.action === "closed" && item?.merged)) label = "Merged PR";
      else if (payload.action === "opened") label = "Opened PR";
      else if (payload.action === "reopened") label = "Reopened PR";
      else if (payload.action === "closed") label = "Closed PR";
      break;
    case "PullRequestReviewEvent":
      kind = "pull";
      item = payload.pull_request;
      if (payload.action === "created" || payload.action === "submitted") label = "Reviewed PR";
      break;
    case "IssuesEvent":
      kind = "issues";
      item = payload.issue;
      if (payload.action === "opened") label = "Opened issue";
      else if (payload.action === "reopened") label = "Reopened issue";
      else if (payload.action === "closed") label = "Closed issue";
      break;
  }

  const number = item?.number ?? payload.number;
  const date = new Date(event.created_at);
  if (!label || !Number.isSafeInteger(number) || number < 1 || Number.isNaN(date.getTime())) {
    return null;
  }

  const title = typeof item?.title === "string" ? markdownTitle(item.title) : "";
  const url = "https://github.com/" + repo + "/" + kind + "/" + number;
  const text = "- " + dateInIndia.format(date) + " · **" + label + "** · [" +
    repo + "#" + number + "](" + url + ")" + (title ? " — " + title : "");
  const apiKind = kind === "pull" ? "pulls" : "issues";
  return {
    key: url.toLowerCase(),
    text,
    detail: title ? null : "https://api.github.com/repos/" + repo + "/" + apiKind + "/" + number,
  };
}

async function loadActivity(owner) {
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = "Bearer " + process.env.GITHUB_TOKEN;

  const items = new Map();
  for (let page = 1; page <= 3 && items.size < MAX_ITEMS; page++) {
    const endpoint = new URL("https://api.github.com/users/" + owner + "/events/public");
    endpoint.searchParams.set("per_page", "100");
    endpoint.searchParams.set("page", String(page));
    const response = await fetch(endpoint, { headers, redirect: "error", signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("GitHub public events request failed with HTTP " + response.status);

    const events = await response.json();
    if (!Array.isArray(events)) throw new Error("GitHub returned an invalid activity response");
    for (const event of events) {
      const entry = entryFromEvent(event, owner);
      if (entry && !items.has(entry.key)) items.set(entry.key, entry);
      if (items.size === MAX_ITEMS) break;
    }
    if (events.length < 100) break;
  }
  return Promise.all([...items.values()].map(async (item) => {
    if (!item.detail) return item.text;
    try {
      const response = await fetch(item.detail, { headers, redirect: "error", signal: AbortSignal.timeout(8000) });
      if (!response.ok) return item.text;
      const detail = await response.json();
      const title = typeof detail.title === "string" ? markdownTitle(detail.title) : "";
      return title ? item.text + " — " + title : item.text;
    } catch {
      return item.text;
    }
  }));
}

const owner = process.env.GITHUB_REPOSITORY_OWNER || process.argv[2];
if (!owner || !/^[a-z\d-]+$/i.test(owner)) throw new Error("A valid GitHub username is required");

const readme = await readFile("README.md", "utf8");
const start = readme.indexOf(START);
const end = readme.indexOf(END);
if (start < 0 || end < start + START.length ||
    readme.lastIndexOf(START) !== start || readme.lastIndexOf(END) !== end) {
  throw new Error("Expected one pair of recent activity markers in README.md");
}

const entries = await loadActivity(owner);
const newline = readme.includes("\r\n") ? "\r\n" : "\n";
const body = entries.length ? entries.join(newline) : "Recent public contributions will appear here.";
const updated = readme.slice(0, start + START.length) + newline + body + newline + readme.slice(end);
if (updated !== readme) await writeFile("README.md", updated);
console.log("Public activity items displayed: " + entries.length);
