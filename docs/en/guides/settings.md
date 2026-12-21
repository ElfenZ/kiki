# Settings pages

The Kiki desktop app exposes preferences in the **Settings** dialog and activity on separate pages such as **Usage** in the sidebar. This page helps you find each control and what it changes; the linked pages hold the full reference.

The Settings navigation has twenty entries across seven groups: **App**, **Models & agents**, **Sessions & work**, **Capabilities**, **Permissions & security**, **Spaces & devices**, and **Advanced**. Under **Models & agents**, **Models** has **Connections**, **Defaults**, and **Recipes** tabs, while **Agents** is a single page. **Extensions & tools** and **Browser & computer** also use tabs.

**"I want to change X" quick lookup:**

| I want to change… | Go to |
| --- | --- |
| Sign in or add an API key | **Models & agents → Models → [Connections](#connections)** |
| How outbound requests identify themselves | **Advanced → Developer & labs → [Request identity](#request-identity)** |
| Version and update channel (Stable / Beta) | **Advanced → About & updates** |
| Agent list, dispatch defaults, and shared prompt fields | **Models & agents → [Agents](#agents)** |
| Low-frequency long-term memory reminders | [`loop_control.continuity_cadence.memory_maintenance`](../configuration/config-files.md#continuity-reminder-settings) in `config.toml` |
| Whether input drafts are remembered | **App → General** |
| Move or subscribe to settings across spaces and devices | **Spaces & devices → Spaces** ([Import and export settings](#import-and-export-settings)) |
| Background-task limits and other engine internals | **Advanced → Developer & labs → [Engine parameters](#engine-parameters)** |
| Scheduled-task runtime diagnostics | **Advanced → Developer & labs** |
| Search and retrieval configuration source | **Capabilities → Search & retrieval** |
| Installed plugins and skills | **Capabilities** (`/capabilities`); **Extensions & tools** shows a summary and links there |
| Run a browser for agent tasks | **Capabilities → Browser & computer → Browser control** |
| Drive the server's own desktop | **Capabilities → Browser & computer → Computer control** |
| Experimental features | **Advanced → Developer & labs**, under **Where experimental features live** |
| Inspect this session's prompt sources | Session header **⋯ → Effective prompts** |
| Temporarily use the preview space for the cockpit | Right-panel header **Cockpit** |
| Token usage and cost | **Usage → History** |
| Running or queued model requests and current counts | **Usage → Live**; its concurrency summary links to **Models → Defaults → Concurrency limits** |
| Change request concurrency limits | **Models → Defaults → Concurrency limits** (`/settings/ai?tab=defaults#st-card-concurrency`) |
| Cap how many local builds and tests run at once | **Models → Defaults → Concurrency limits**, under **Local heavy tasks** ([details](#local-heavy-tasks)) |
| Send usage to another service | **Usage → Export** |
| TUI theme, editor, and other CLI-side preferences | The `/config` commands in the terminal, see [CLI counterpart](#cli-counterpart) |

## Import and export settings

Open **Settings → Spaces & devices → Spaces** to export a space or import settings into a target space.

To export, choose **Export** on the **Portable spaces** card and pick the source space, output format (`.kiki.age` encrypted archive, `.kiki.tgz` archive, or a plain folder), and credential policy (**No secrets**, **Encrypted** with a passphrase or device key, or **Plaintext**). External account sign-ins are not exported; enable credentials only when you intend to transfer stored API keys privately.

To import or subscribe, choose **Subscribe / Import**, confirm the target space (new imports default to **Main space** when multiple spaces exist), and pick one of the source tabs:

- **Subscription URL**: paste a remote `.kiki.tgz` or `.kiki.age` URL to preview scopes, bind missing local models, and subscribe (**Auto-sync**, **Manual**, or **One-time import**; passphrase-protected URL archives support **Manual** and **One-time import** only).
- **Local archive**: drop, browse, or enter a local `.kiki.tgz`, `.kiki.age`, or legacy `kiki-settings-*.json` (`kiki.settings` v1) file for a previewed **One-time import**. Legacy JSON files import explicit settings, user Profiles, user MCP definitions, and space-scoped appearance preferences while skipping device-local layout and locale fields.
- **Folder / Git**: link a local folder or Git repository to inspect, compare, or sync changes selectively.

Preview shows every item that will be written, skipped, or blocked before anything changes on disk. Configuration reloads after applying; profile changes and settings that apply only to new sessions take effect in a new session, while an existing conversation keeps its bound prompt sources until you [rebuild its context](../customization/agents-and-subagents.md#rebuilding-a-session-context).

## Connections

**Settings → Models & agents → Models** opens **Connections** (`/settings/ai?tab=providers`) by default. The other tabs are **Defaults** (`/settings/ai?tab=defaults`) and **Recipes** (`/settings/ai?tab=recipes`). The old `/settings/models` and `/settings/providers` addresses redirect to Connections. The status card reports which model new conversations use (or that none is connected) and shows connection and attention counts. When a connection needs a fix, a **Needs attention** list appears before the single **Connections** list. The **Command-line agents** and **Decision models** folds follow the list, then **Maintenance**.

Each row shows only the provider's name, status, model count and picker switch, with the management entry at its end; search matches provider names and the IDs and names of their models. The list orders by switch state first, enabled above disabled, then by full display name within each group: case-insensitive, Chinese by pinyin, digits in natural order, and ties by ID.

A line above the list states whether model specifications come from models.dev or the built-in snapshot, when the last update succeeded, and offers a manual refresh. Opening the page updates them in the background when no usable cache exists yet or the last success is more than 24 hours old. A failed refresh keeps the saved specifications and is never reported as a successful update.

**Add connection** opens three choices: **Sign in with an account**, **Enter an API key**, and **Check for a sign-in already on this computer**. The account choice offers subscriptions such as Kimi Code, ChatGPT (Codex), Grok Build and GitHub Copilot; an account already connected is not offered again, and an expired sign-in is repaired on its existing row. For an API provider, choose **From the directory** to fill in an address and model list from models.dev, or **Enter it myself** to supply a protocol, address and key, including for a local server.

Chat providers share one dialog for adding and managing; plugin-provided providers and decision connections keep their own in-row editors. The dialog has three tabs — **Models**, **Endpoint & key**, and **Advanced** — and an existing provider opens on **Models**. Switching tabs keeps the draft and the search, and a tab with unsaved changes is marked.

**Models** fetches the list of what the provider currently offers only when you ask for it, then searches those results or takes a model ID typed directly. Below it are two columns: the left one lists what the provider offers, and ticking a box adds that model to the draft while clearing it removes the model again, with the selected count and the total always shown; the right one lists the added models with name, context and star. The round minus at the end of a row removes a model, changing only the draft; a saved model can be put back. In both columns the ID is left out when it differs from the name only by case or separators; the full ID is in the detail. Picking a row opens its detail across the full width underneath; with nothing picked the two lists take the whole tab. Narrow screens turn the columns into **Available** and **Added** segments, and the detail still sits below.

The detail header carries the name, the default control, the **Available in chats** switch on saved models, and closing the detail; the whole detail collapses. One line states the specification status: whether a reference specification matched. You can look at the match or the differences from it.

**Basic settings** and **Advanced settings** are segments you switch between; neither collapses on its own. **Basic settings** holds the model ID, display name, limits, capabilities and thinking efforts. **Supported thinking efforts** is a multi-select, and **Model default effort** below it is a single select offering **Unspecified** and this model's supported levels. When left **Unspecified**, it names the usable global default (for example **Can use the global default: High**) or the specific reason it is unavailable; saved per-agent thinking effort overrides are listed here too. Limits are three separate fields (context window, maximum input and maximum output).

**Advanced settings** holds the request-format override, images and request identity; a saved model also gets default request parameters and a billing model there, while an unsaved one says to save the provider first. The billing model only affects usage pricing and export, never the model sent to the provider.

When you add a model, the supported levels the provider declares, and a model default inside those levels, are prefilled into the matching fields. Saving checks that the model default effort is a supported level; cancel or close writes nothing, and a failed save keeps the draft. A thinking effort you picked or cleared yourself is not restored by later refreshes. The star sets this provider's default model, and a second click clears it; the global model for new sessions comes from the **Default model for new conversations** picker at the top of the page.

**Endpoint & key** holds the protocol, base URL and API key, followed by the test request and its most recent result. The protocol appears only here. The dialog's **Advanced** tab runs from request identity through images, default request parameters, decision use and extras (model-list source, custom headers and environment variables), with removing the provider at the bottom and a note of what that deletes.

New models and every other change stay in the draft and go out with the dialog's save; closing with unsaved changes asks first, and focus returns to the row that opened the dialog. The decision switches, the default request parameters and the billing model each save on their own instead of with that bottom save, and take effect on the next request once saved.

Model parameters follow the models.dev specifications. Fields are filled in automatically only when the match is unique and explicit — the exact ID, a verified alias, or one hit after normalizing; the match line names the specification and how many fields it can fill. Similar or multiple candidates are left for you to search and pick. Limits that the provider itself declares are never overwritten, and values you edited by hand stay as they are. Models already configured can be compared the same way, filling empty fields only or ticking individual fields to overwrite. Protocol, key, billing and request identity are not copied from a specification.

The **Command-line agents** fold holds local engines such as AGY CLI, Codex and Claude Code. Enable an engine there, then choose it from the conversation's runtime picker. **Let an outside client use Kiki** opens **Spaces & devices → Access → External clients** (`/settings/connection-services?tab=clients`); the old `/settings/external-clients` address redirects there. The **Devices** tab holds web access and the Cloudflare tunnel; **Other spaces** holds the spaces allowed to connect here.

An account provider is created by its sign-in, so its dialog has no protocol, address or key to fill in. Open the management entry to see which account is behind it, what the vendor says it has left, and the action that changes the sign-in. Signing in and out take effect immediately rather than with this draft's save or cancel:

- **Connected** — the credential works, and Kiki renews it on its own. **Sign out** ends that sign-in inside Kiki and removes the models it added; at the provider you stay signed in.
- **Sign-in expired** — the provider no longer accepts it. **Sign in again** replaces it on this same connection; nothing is added to the list.
- **Sign-in didn't finish** — the flow ended without a credential: you declined it, the code expired, or it failed. One line says which, and the row is left as the server reports it.
- **Waiting for you** — a sign-in is running, with the code, **Open verification page**, how long it stays valid, and **Cancel sign-in**.

A completed sign-in adds that account's models to the catalog on the server. The **Models** list in its management entry shows those models along with the sign-in state.

Signing out here affects Kiki only. The provider keeps its own record of your subscription, and signing in again reconnects the same account.

### Reusing a sign-in this machine already has

For Codex, Grok Build, and Kimi Code, a connection can reuse the sign-in their app already holds on this machine instead of creating another one. Kiki renews the credential when needed, but does not copy it or start the other app; signing in or out here does not change the app's own sign-in.

"This machine" is the machine Kiki's **server** runs on. That is usually the one you are looking at; when it is not, **Look somewhere else on the server** takes a directory to read from instead.

**Check this machine** reports which account is on the other side and where it is kept — a file, the system keyring, or an encrypted store — and **Use this sign-in** then attaches that exact account. A credential that was replaced in between is refused rather than adopted, and one that is due for renewal is used and renewed.

If the machine cannot be used, the page says why in terms you can act on — no account for that service, signed out, stored somewhere unreadable, or belonging to a different account — and offers nothing to attach.

**Stop using it** lets go of the machine's sign-in for this connection. It removes Kiki's reference and the models it provisioned; the sign-in itself is still there, and the other app is unaffected.

### Timeouts

Open **Settings → Spaces & devices → This device's connection**, then **Current connection** and **HTTP requests** (`/settings/connection?tab=current`). These settings govern requests from this interface to the Kiki server, not the provider connections above:

- **Request timeout (seconds)** — the default deadline for ordinary requests this interface makes to the Kiki server.
- **Reading timeout (seconds)** — how long a history or content read may wait before Kiki gives up on it. The default is `0`, meaning no deadline: a large or slow conversation loads as long as it takes. Set a number of seconds if you would rather a stalled read fail quickly.

A reading timeout only bounds waiting; it never limits how much can be read. A changed value applies to the **next** read — it does not interrupt one already running, and it does not reconnect anything. Leave it at `0` unless you specifically want a ceiling. These are GUI settings, not keys in `config.toml`; the server-side memory budgets that govern how much history is kept in memory are separate — see [`transcript_memory`](../configuration/config-files.md#transcript-memory).

## Models and Recipes

**Settings → Models & agents → Models** opens **Connections** (`/settings/ai?tab=providers`). To edit a model, choose the management entry at the end of a provider's row and pick one from the added models on the **Models** tab; its detail opens below the list rather than in a second form. **Defaults** (`/settings/ai?tab=defaults`) sets the models used for other tasks, and **Recipes** (`/settings/ai?tab=recipes`) holds the Recipe library. `/settings/ai?tab=providers&model=<model id>` opens that model's editor directly.

In **Connections**, the switch on a provider's row covers all of that provider's models, and each model has its own switch in the dialog; together they decide what appears in the conversation’s model picker. Both switches start on. Turning off a provider hides all its models without changing their individual switches. The current conversation can keep using its model; the picker marks it as **Disabled** and it cannot be selected again while the switch is off. Plugins manage their own providers.

The **Default model for new conversations** picker at the top of the page and the star on a model row in the model list both set the global model for new sessions. The models used for titles, the fast model and subagents, and the **Global default thinking effort**, are set in **Defaults**.

The **Global default thinking effort** card under **Defaults** offers a switch and a set of levels: **Choices come from the new-session default model. If neither the agent nor the model specifies an effort, the global default applies only when the target model supports it.** After you switch the default model, if the stored level is no longer supported, the card shows the stored value and asks you to choose a supported effort above instead of silently rewriting it. With no global level set, it shows **No global effort is configured.**; a reference level from the current new-session default model is shown separately and is not treated as set. **Clear stored effort** deletes the stored global level.

In [**Connections → Decision models**](#connections), choose a decision connection or existing chat model independently for permission review and Memory Advisor, and use **Add decision service** in the same card to add Jev, a compatible System One service or a reranker using the existing connection credentials. Decision services need a remote model name, not a chat-model entry. A connection keeps its protocol, endpoint and key; each job can override its remote model name. Pair-score services are offered only for memory ranking. See [decision connections](../configuration/providers.md#decision-connections).

In the model editor, change request settings and prompt text, then **Save** once. The identity selector keeps **Shared**, **Main agent**, and **Delegated agent** drafts separate; saving includes edits made in all three. Advanced fields edit the same model rather than a second form. Editing text loaded from a file stores an inline copy on the model, leaving the source file unchanged. **Remove model** is at the bottom of the editor and asks for confirmation.

Opening a prompt does not by itself leave the shared group. While **Main agent** or **Delegated agent** still follows that group, the first **Save** of a prompt copies the whole effective group onto that identity, including unchanged file references and timing. Later edits to the shared group no longer change it. A steering source set to **Follow the user-message setting** uses the steering text and timing already in effect for user messages on the selected identity. That is the saved steering, not the words of the user message. After the identity has its own prompt copy, this reads the steering on that copy. A source left unconfigured stays off.

Usage fields on an identity are separate from that copy. Changing **Thinking effort override**, **Service tier**, **Max generated tokens**, **Automatic compaction point**, or **Context budget** writes only that field. When a shared **Context budget** or **Max generated tokens** is already set, a higher value on the identity does not raise it, and a lower value tightens it. **Thinking effort override**, **Service tier**, and **Automatic compaction point** take the identity's value; the thinking effort override is an identity-level setting that writes only this field and takes precedence over the model default and the global default, and **Use shared again** restores that field. Leaving a field out of the save keeps it.

**Model switching** is under **Defaults** on that page (`/settings/ai?tab=defaults`). It sets the default and **Ask before switching**. **Direct** keeps the current context, **Summarize first** compacts it, and **Fresh context** starts a new window. Exception rules match canonical model ids. `*` and `?` are the only wildcards, an empty side matches any model, and the first enabled rule wins. **Save rules** replaces that list and does not change the default or the ask setting. The fields are [`[model_switch]`](../configuration/config-files.md#model-switch).

A [Recipe](../customization/recipes.md) contributes a reusable set of prompt and model-setting overrides. In the model editor, choose **Choose a Recipe**, then browse installed packages, configured markets or **Import**. Preview a URL or an absolute path on the server; HTTPS ZIP imports also need their SHA-256 checksum. Reading or selecting a package does not apply it.

- **Apply to model** commits the selected Recipe together with the model's current unsaved edits. **Restore manual settings** removes that model's Recipe reference and saves those edits too; it does not erase saved manual values or a profile's separate Recipe.
- **Install and apply** installs the preview and performs that same model save. **Install only** stores the package without applying it or saving model drafts. If applying fails, the installation, selection and drafts remain; correct the reported problem and retry **Apply to model** without reinstalling.
- **Copy and edit** creates an independent local Recipe; **Extend from this** keeps a parent reference. In its author view, edit **Prompt words** or **Source files**, then **Save Recipe**. This saves the package, not a new model selection. Mixed inline/file text stays in separate editable segments. A notice appears when a prompt edit will rewrite the manifest's TOML formatting; file-only edits leave that manifest unchanged.
- **Download as ZIP** shares the accepted package, including inherited content, without uploading it. Save author drafts first. A profile can also reference an installed Recipe through its [Markdown frontmatter](../customization/prompt-fields.md#recipe-model-presets).

Recipe values cover only the fields or prompt slots they declare; uncovered settings keep their lower-layer values, and explicit profile differences still apply. A running conversation keeps its bound revision. Use [Rebuild context](../customization/agents-and-subagents.md#rebuilding-a-session-context) while idle to adopt current sources.

### Request identity

**Settings → Advanced → Developer & labs → Request identity** (`/settings/developer?tab=identity`) is the central page for the global default, built-in and custom identities, client versions, where each identity is used, and recent requests. A provider or model can also set its own identity in that editor's **Request identity** section; the later layer wins. The old `/settings/identity` and `/settings/ai?tab=identity` addresses redirect here. See [Request identity](../configuration/providers.md#where-to-configure-it).

## Local heavy tasks

**Models & agents → Models → Defaults → Concurrency limits** (`/settings/ai?tab=defaults#st-card-concurrency`) also carries the **Local heavy tasks** editor under the request rules. It caps how many local builds and tests run at once in the Kiki service you are connected to: with the default limit of `2`, two matching commands run together and a third waits until one of them finishes. The limit stays inside that service: another CLI or another computer keeps its own. It is off by default; while off, nothing is matched and no command waits, so each command takes its ordinary execution path.

The switch turns the limit on. **Maximum concurrent local heavy tasks** accepts a positive whole number and defaults to `2`. **Project rules** adds a match for a command the built-in detection misses: pick a project, then enter the program and the arguments it starts with as a JSON array, such as `["python", "run.py"]`. That rule matches `python run.py --fast` but not `echo "python run.py"`. **Add rule** and **Remove rule** edit the list in place, and **Save** writes everything at once. Detection itself needs no rule: package-manager `build`, `test`, `typecheck` and `lint` scripts and the usual build and test programs are recognized automatically. See [`local_heavy_tasks`](../configuration/config-files.md#local-heavy-tasks) for the exact field reference and match rules.

Changes apply without restarting. Raising the limit starts a waiting command at once, and lowering it leaves running commands alone. Turning the limit off stops matching and admission but keeps the commands already running or waiting: a waiting one starts as soon as its ordinary execution checks pass, so Settings asks you to confirm that choice before saving it.

A waiting command appears as a `queued` task in the session's **Run** panel, on its tool card and on the **Tasks** page, with its wait time and a **Cancel queue** action. Cancelling it there, or with `TaskStop`, ends it without starting anything. The session's panel shows only that session's commands; its **Open in Live** link opens the service-wide list under **Usage → Live**, which also counts commands in private or unloaded sessions without listing them.

A slot covers one command. It is released once Kiki confirms that command's cleanup, which does not establish that every process the command spawned has exited. When cleanup cannot be confirmed, the row says it is cleaning and offers **Retry cleanup**; use that, or `TaskStop` on the same task, before starting replacement work.

## About

**Settings → Advanced → About & updates** (`/settings/about`) shows the current version and owns the update settings. **Update channel** picks Stable or Beta, and every check — automatic or manual — reads the channel from here. **Check for updates automatically** turns the daily check on or off; with it off, only **Check for updates** checks. The **When an update is found** setting applies: **Notify me** shows a dialog with the version and a short summary and waits for you, while **Download and install** starts the install without that dialog. Either way, Kiki asks before closing spaces that still have running work.

The dialog's three choices are saved rather than repeated each time: **Remind me tomorrow** comes back 24 hours later, **Skip this version** silences that version on that channel only, and a newer version still comes either way. Before installing, Kiki re-checks the channel and the version and refuses an offer that has changed underneath you. If a choice cannot be saved, the dialog stays open and asks you to try again. See [Kiki desktop](../getting-started/desktop-app.md#update).

## Memory

**Settings → Memory** (`/settings/memory`) separates the overall **Allow memory** switch from **Memory Advisor**. The advisor card shows its source and links to [**Connections → Decision models**](#connections) to change it. Choose a source and enable the advisor to start using it, or test the saved source with sample data. **Advanced** contains selection and request budgets and diagnostics. The advisor switch is in Settings → Memory and in the `Ctrl-K` command. The separate Memory page header shows a status sentence for the advisor, not a switch. Turning off the Settings switch retains the configuration and restores the previous memory selection and text. See [Memory Advisor](./memory.md#memory-advisor) for setup.

## Agents

**Settings → Models & agents → Agents** (`/settings/agents`) is one page with no tabs. When a profile needs a fix, a **Needs attention** block appears. The agent list groups **Main agents** and **Helpers** for the selected workspace; open an entry to edit it. An agent's own **Child agents** policy stays with that entry, while the **Dispatch** section holds defaults that apply across agents. The **Advanced** fold contains subagent model rules and shared prompt fields, including the `[prompt]` overrides in `config.toml`. Agent identity and loading controls are under [**Advanced → Developer & labs → Engine parameters**](#engine-parameters). See [Agents and subagents](../customization/agents-and-subagents.md#capability-visibility) and [Prompt field overrides](../customization/prompt-fields.md).

## Engine parameters

**Advanced → Developer & labs → Engine parameters** (`/settings/developer?tab=engine`) holds background-task limits and other engine internals, including agent identity and loading controls moved off everyday pages. Scheduled-task runtime diagnostics remain on the **Developer & labs** overview (`/settings/developer#st-card-cron`); older links to that card redirect there.

Periodic memory-maintenance reminders run on their own schedule. To stop just those while keeping standing-instruction and pre-compaction checks, set `memory_maintenance = false` in `config.toml`; memory tools, approval and task notes remain available. See [Continuity reminder settings](../configuration/config-files.md#continuity-reminder-settings).

## Notifications & messages

**Settings → App → Notifications & messages** (`/settings/notifications`) is its own entry in the settings sidebar. It has three tabs: **Channels & accounts** (`/settings/notifications?tab=accounts`), **When to notify** (`/settings/notifications?tab=rules`), and **This device** (`/settings/notifications?tab=device`). Old `?tab=im` and `?tab=channels` links open **Channels & accounts**; `?tab=away` opens **This device**.

**Channels & accounts** has a single **My channels** card: two-way accounts such as QQ, Telegram, and WeChat (tagged **Two-way**) and one-way bots and webhooks (tagged **Alerts only**) share one list, which you can search and filter once it grows. **Add channel** opens a side panel where you pick a platform, and then **Talk with Kiki** or **Alerts only** when that platform offers both; the steps for binding a chat are in [Phone session](../features/phone.md). Expand **Advanced** on a two-way account row for QQ's **Configure account** link, which opens the kiki-qq plugin settings. QQ 0.4.0 offers mobile QQ QR setup alongside manual credentials and OneBot settings. Confirm the bot on your phone, check the returned AppID, then choose **Save this account**. Saving leaves a stopped connection stopped; an enabled connection reconnects using the new credentials.

Under **Conversation rules**, **Combine rapid messages** joins text and attachments sent close together into one turn; it starts off, with 2-, 3-, and 5-second presets. Each chat can follow the default or choose its own delay. **Voice transcription** uses an enabled ASR plugin in **Auto** mode; select its provider chip or enter `plugin-id/provider-id`. Choose **WAV path only** to keep audio references without automatic transcription.

**When to notify** has **Notification rules**: the master **Send notifications** switch, quiet hours, **Skip the session you are viewing**, and **Skip short work**. Its **Which channel hears what** table has one row per push channel and one checkbox column for each event, **The conversation finishes** and **A question is waiting**; **The conversation finishes** uses the same work-completion decision. This table is the only place to choose which events a channel receives; per-channel event checkboxes are no longer in each channel row. Previously disabled masters, connections and channels stay disabled. New configurations default to on with **Skip short work** at `0` seconds, so short replies qualify too. Raising it filters short-work notices for those channels, without changing what completion means. Channel rules are saved by the connected server.

Under **This device**, **System notifications**, **Allow system notifications** controls session notifications and pending-input reminders from other spaces on this device. When notifications are supported, a status line states whether system permission is allowed, not asked yet, or blocked. The default-on **Notify when the conversation finishes** switch notifies when you are not viewing that conversation, including when another conversation or Settings is open in Kiki. Completion means the assigned work has settled: the main agent has finished, finite background tasks and subagents have settled, and their results and any automatic continuation have been handled. A turn ending alone does not notify. Resident servers, watchers and future schedules do not keep work unfinished; approvals, questions, failures and user stops are not completion notices. In a browser, allow this site to send notifications; if you previously denied permission, restore it in the address bar’s site permissions.

Open the notified conversation, or a child-agent view within it, to clear its unread badge and its Windows Notification Center entries. Windows can hide the banner automatically without marking the conversation read; its Notification Center entry remains until you view the conversation or dismiss the notification yourself. Focusing Kiki, visiting Home or Settings, or opening another conversation does not mark it read. Notification clicks open the same conversation in its original home and connection; other conversations remain unread. A conversation left open in a hidden or unfocused window is not marked read until you return to it.

After a brief disconnect or app reopen, Kiki catches up completion receipts retained by the running server for ten minutes, without repeating receipts already observed on this device. The first launch does not replay historical completions. System-notification switches are saved on this device.

## Search & retrieval

**Settings → Capabilities → Search & retrieval** opens **Overview & source** (`/settings/search`). The old `/settings/environment-tools` address redirects to this page; its `tab` value selects a search tab (`overview`, `search`, `fetch`, `providers`, or `advanced`). It inspects the built-in search and retrieval module — the capability behind the `WebSearch` and `FetchURL` tools — showing which configuration source is in effect and whether the server reuses the local search configuration. The equivalent configuration lives in `config.toml` — see [Configuration files](../configuration/config-files.md#nb-search).

In the **Search** tab, choose **Add service → Zhihu Open Platform** and enter an API key from [developer.zhihu.com](https://developer.zhihu.com) (or bind `NB_SEARCH_ZHIHU_API_KEY`). Adding it provisions `zhihu.default` along with `zhihu.search`, `zhihu.global` and `zhihu.synthesis` without replacing your selected default lane. **Check key status** shows each capability's official daily request quota separately, including its reset time and timezone. The same meters appear under [Usage → Quotas](#usage).

The same section's **Advanced & diagnostics** tab carries a **Full-text index** card for searching your own session history. The first index is built in the background, newest sessions first, and the card counts what is done so far. If the index stops for a reason you can fix, that card is where **Restart the indexer** appears; when indexing is off or unavailable by configuration, there is nothing to restart and the reason is stated instead.

## Browser control

**Settings → Capabilities → Browser & computer** opens on its **Browser control** tab (`/settings/browser-control?tab=browser`), which brings together the overall browser verdict, the connection list, and four setup sources. **Computer control** is the second tab.

**Allow browser** sits at the top of the page beside a single verdict line that states whether the agent can currently use a browser, how many browsers are allowed, which default is active, or the first gate that blocks browser control. It stays allowed unless this server has turned it off. **On for new sessions** chooses whether a new conversation starts with the tools. A conversation can turn them off, or back on while they are allowed. The next model request uses that choice. The allow switch does not change which browsers are installed. It makes browser tools available subject to the conversation’s tool settings. If the open conversation still has an older tool selection, **Apply current tool settings** previews the target conversation and updates only its tools after confirmation. Its prompt, model and history stay unchanged; explicit tool selections and denied tools remain restricted. Older bindings whose tool source is unknown are never widened automatically.

Under **Browser connections**, every saved browser appears in one list with its name, connection type, location, runtime state, a **Default** tag on the active default, and, on the right, the row's allow switch and **⋯** menu. Turn a browser's switch on to let the agent use it; turn it off to take the permission back immediately. The **⋯** menu holds **Set as default** (**Clear default** when it already is), check, connect or **Disconnect**, and delete; it is the single place to choose which browser new sessions use. With no default, the verdict line reads **no default, each call names one**. Allowing a browser and choosing the default are separate: turning off a switch leaves the default where it is (and the verdict line calls out when the selected default is not allowed), and a failed default change leaves the allowed browsers as they were so you can try again.

Pressing **Add browser** on the list's heading row opens a side panel in two steps. The first step, **Pick a browser for the Agent to drive.**, lists the four routes in order (Kimi Browser Extension, Independent browser, Codex browser extension, Ego Lite), each with one line of description and the server's readiness word, followed by **Configure manually**. The second step opens that route's own setup (or the manual form), with a back button in the panel header; finishing a route keeps the panel on its connected state while the list behind it refreshes. The same four sources also stay manageable in the **Browser sources** fold under the connection list:

- **Kimi Browser Extension**: drives the browser you already use, with your own sign-ins. Kiki installs the plugin and local bridge; add the extension from your browser's store and approve it there. An existing usable bridge can connect even when its version differs from the bundled download. **Advanced options → Check and update** downloads the verified release; a failed update keeps the previous installation, and a running bridge stays on its current version. The **WebBridge readiness** fold inside this route states whether the local bridge is working, offers **Check again**, and — while a component is missing — the consented **Set up WebBridge** action.
- **Independent browser**: Kiki manages a separate browser and sign-in profile. **Set up** downloads its components; **Connect** starts control, and **Open browser** opens or activates its window. **Advanced options** provides **Check and update** and, on a Windows server, **Create desktop shortcut**. Updates keep a running browser unchanged; shortcuts appear on the server's desktop without overwriting unrelated shortcuts.
- **Codex / ChatGPT browser extension**: a setup source for the Codex or ChatGPT desktop app and its browser extension. **Set up** prepares the bridge components. Discovered pipes that are not yet saved appear under **Found here, not saved yet. Tick one to save it and let the Agent use it.**: checking one saves that connection, allows the agent to use it, and leaves the current default unchanged. These are unverified endpoint candidates (desktop app tools share the same pipe-name prefix), so a newly saved pipe reports that approval is not yet confirmed until a browser handshake succeeds. Saving does not open the pipe, approve the extension, register a native host, or restart the browser. Kiki handles a real permission request when the app or extension sends one. **Official instructions** stay on the route. If no candidates are listed, check the official host and runtime diagnostics; an empty list alone does not mean the extension is disabled. If saving fails, the checkbox stays clear and the page says why, so you can try again.
- **Ego Lite**: install Ego Lite yourself from its official download page and finish its own setup window. Kiki does not install Ego Lite and does not import Chrome data. There is no component-install button. When Ego Lite is not installed, the row links to the download. If it is already installed and its own setup is finished, this page checks that installation and can show it ready; an unfinished Ego setup window stays unfinished, and a process that merely exits is not treated as ready. **Check Ego Lite** runs that check again. When ready with no saved connection yet, checking its discovered item under **Found here, not saved yet. Tick one to save it and let the Agent use it.** saves and allows it. Advanced fields on the connection are the CLI path, an optional profile id, and an optional service name.

Each source has its own switch. Turn a source off to stop discovery, connection and tool use for that source. The connections you had checked stay checked, and turning the source back on restores those same allowed connections. A connection that was not checked, including one found while the source was off, stays unchecked.

Each source row states its own status and **what it still needs**, and puts the next action on that same line: **Set up** while a component is missing, the store link while only the approval is left, and **Allow browser control** while only the capability switch is. Once everything Kiki can install is in place, the Kimi and Independent rows stop asking you to install. Step details sit in the **What this server checked** fold.

**Allow browser control** is the same consented action, on this page. When the capability switch is the only thing missing, that one confirmation installs whatever is still missing — nothing at all when the components are already in place — enables the plugin, and allows browser control (launching or attaching) for the server. The confirmation says all three before you accept. Browser control is available by default; components still need consented setup and a connection starts only when requested. The action also restores a saved off choice when you explicitly confirm it.

If something outside this page holds browser control off — an environment variable, or a runtime override on that host — no action here can change it. The row says exactly that instead of offering a button, and **See what holds it off** names the override responsible.

Opening a row in **Browser connections** expands that connection's editor under the row while the list stays visible; opening a row never changes state, and allowance stays on the row's switch. Existing connections retain their id, type and default after upgrades; a display name never selects a provider. Saved Codex connections can be renamed here without changing their runtime or browser binding. Under **Add browser → Configure manually**, you can create a connection in one of three styles:

- **Profile (Independent agent browser)**: Kiki starts and manages a browser of its own on the server, with a profile (sign-in state) of its own — your everyday browser cookies are not copied. Optional extras: an installed Chrome or Edge instead of the bundled one, and **Show the browser window** (off by default, so it starts headless).
- **CDP (Existing or remote browser)**: attaches to a browser that already exposes a CDP address and starts nothing new. That address names the machine the browser runs on, which may be a different machine.
- **Kimi WebBridge**: creates a record bound to the local Kimi WebBridge HTTP daemon on the server, with no endpoint address required.

Each connection can be checked, connected and disconnected on its own. A check starts the managed driver and reads its session and tab state; a CDP connection handshakes with the endpoint and lists its targets; a Kimi WebBridge connection checks the local bridge. None of them opens a page. Saving writes configuration only and ends that connection's current running session first. **Disconnect** releases the connection: a borrowed CDP or WebBridge browser stays, an instance Kiki started is closed. The default browser applies to sessions created afterwards; turning a connection off never swaps in another one.

The driver, and any browser Kiki starts, run on the Kiki server — not on the device showing this window; the components live under `<Kiki home>/browser/resources` on the machine that runs them.

Agents use these connections through the [browser tools](../reference/tools.md#browser-tools), naming a connection by its id — never by display name. The capability flag and the connections themselves live under [`[experimental]`](../configuration/config-files.md#experimental) and [`[browser_control]`](../configuration/config-files.md#browser-control) respectively.

## Extensions & tools

**Settings → Capabilities → Extensions & tools** (`/settings/extensions`) keeps source and default controls for Skills and MCP. Its **Plugins**, **Skills**, and **MCP** tabs remain; the summary line above them reports installed plugin and skill counts and links to the main **Capabilities** page (`/capabilities`), where installed plugins and skills are listed. The old `/settings/plugins`, `/settings/skills`, and `/settings/mcp` addresses redirect to their tabs on this page.

Selecting a plugin on the Capabilities page opens its own Settings page (`/settings/extensions?plugin=<id>`). The old `/settings/plugins?plugin=<id>` address redirects there. If a plugin has its own settings panel, use **Enable** to open it when the plugin is off, or **Retry** if the panel fails to load. The panel uses this app's colors and language when it supports them.

For plugins without a dedicated settings panel, Kiki shows their declared fields, grouped where applicable. Use a model or connection picker where one is offered. A stored secret is marked as configured without showing its value. **Save** and **Discard** appear after you make a change. A failed save keeps your draft and the last saved values; leaving with unsaved changes asks first. If the plugin manages its settings in a workspace panel, use the **Open** link named for that panel.

**Remove plugin** is at the bottom of the page; it asks first and names what it takes with it, as the [plugin manager](../customization/plugins.md#install-and-manage) does. A plugin with neither settings fields nor its own settings interface still gets a page with its switch and Remove plugin.

A plugin's Settings page has its own address, so you can copy it, refresh, or use the browser's back button and return to the same plugin. The page can also be opened from the plugin's Capabilities entry and from the package button on a [media source](../customization/plugins.md#configuring-a-source).

## Workspaces

**Settings → Sessions & work → Workspaces** (`/settings/workspaces`) lists the folders known to this server. Each row has one visible verb, **New session**; its name opens that workspace's page (`/settings/workspaces?workspace=<id>`) to rename it, choose its [plugin defaults](../customization/plugins.md#choose-where-a-plugin-is-used), or set memory to inherit, on or off. **Pin to the top** is in the row's **⋯** menu. Choose **Select** to show checkboxes and bulk actions. The root path identifies the workspace but is not edited here.

**Workspace trust** controls whether Kiki loads that project's configuration, MCP servers and hooks, and permits its project profiles to name external executors. Trust changes only when you explicitly use the switch; opening the page grants nothing and does not change tool approval mode. The **Agents**, **MCP servers** and **Skills** links keep this workspace as their target. Profiles retain their file source and write scope. MCP entries from plugins or project files are read-only here; editable user entries still save to the user configuration, not a new workspace copy. A missing workspace is reported rather than silently switching to another one.

## Computer control

**Settings → Capabilities → Browser & computer** has a **Computer control** tab (`/settings/browser-control?tab=computer`); the old `/settings/computer-control` address redirects to it. The tab leads with the overall desktop verdict and the allow switch, then the computer MCP connections; the machine facts, executor install details, and model usage preference sit in the **Advanced** fold under the connection list. Desktop actions run on the machine hosting the Kiki server, through a pinned open-source executor; nothing is installed or connected automatically.

**Allow computer control** sits at the top of this tab beside a single verdict line that states whether the agent can currently drive the desktop, which connection is active, or the first gate to resolve (such as **Install executor** when the active CUA path is not installed yet). It stays allowed unless this server has turned it off. **On for new sessions** chooses whether a new conversation starts with the tools. Off for one conversation leaves them out of that conversation. Turning allow off leaves them out everywhere, including a task that names them. Changing allow updates the tools a computer connection that is already running offers. Tool policy can still deny those tools, or only some of them, and the page says so. The switch does not install the executor or connect the desktop. The usage preference below does not grant or remove the tools.

**Install executor** downloads and verifies that release, then registers a global MCP connection named `kiki-computer` (the driver's path plus `mcp` arguments). **Installed** on the **Bundled CUA executor** line means the pinned files verified — it does not check that anything can actually be controlled, and it does not touch the desktop. The machine line names the host that would be driven (**Kiki server** is the connected server, so over a remote or SSH connection the desktop is that host's own graphical session), with **Check status** and an **Install details** fold for step-by-step verification.

Under **Computer control connections**, **Active connection** on the list header chooses which computer MCP connection runs (defaulting to the CUA default path), Opening a connection row expands its form under the row to edit its command, arguments, run location, or environment variables, **Test** the connection, or **Stop control**. **Add** on the heading row opens the add view: **Add manually** creates a custom connection, and on a Windows server the **Register an installed Windows-MCP 0.8.8 environment** fold there registers an existing Python interpreter and `--config` file into the global MCP configuration without running `uv`, `install`, `auth`, or `serve`, and without automatically switching the active connection.

**Model usage preference** only guides the model. It does not grant or remove the permission the switch and tool policy decide. It defaults to **Avoid**: models generally avoid computer control unless you or your rules explicitly request it, and prefer existing CLI, API, MCP, short-script, and browser-specific capabilities. **Prefer** favors computer control for suitable interactive tasks. Both choices respect your current explicit instructions, tool availability, correctness, and permissions. Picking **Avoid** or **Prefer** saves immediately and applies on the next model request without changing tool permissions or installation; a failed save reverts to the stored value and reports the error. The source tag shows the effective configuration layer; **Restore inherited** removes this server's override and adopts the inherited value, which can also be **Prefer**.

The main agent of each session uses the executor's own tools through the existing [MCP](../server/mcp.md) mechanism and permissions. Children need an explicit computer-tool opt-in; the usage preference does not enable their tools. See [`computer_control`](../configuration/config-files.md#computer-control) for the field and tool-selection rules. The pinned Windows executor watches the primary display and cannot pick a different one. On macOS the desktop permission travels in the calling process, so grant it where the driver reports it missing.

**Stop control** ends the cua processes this service started and disables an editable connection's configuration. Another client or another Kiki instance may still be driving that desktop.

## Composer

**Settings → App → General** (`/settings/general`) holds **Persist composer drafts** on the **Composer & session** card. It controls whether new-session choices (model, effort, workspace, working directory, profile) and per-session draft text are written to this browser. Turning it off clears the saved store. See [Workspace and session management](./sessions.md#session-storage).

## Dispatch capabilities

On **Settings → Models & agents → Agents** (`/settings/agents`), open an agent and use **Child agents** to decide what it may start. The **Dispatch** section holds defaults that apply across agents: the default helper, the helper panel's open mode, and its tool settings. **Advanced** contains the subagent model rules. **Allow creating child agents** is **Not declared**, **Allowed**, or **Off**. **Not declared** follows the layer above this profile. **Off** stops this agent from starting child agents, including a definition supplied by path. **Preset list** chooses the named presets and routes it may start; a grey value is the child's own until you set one here. **Recommended first** is only an order, and does not allow or forbid a child. **Never dispatch** refuses those names even when the preset list would allow them. A missing model or preset is reported on the profile, separately from whether creating child agents is allowed. See [Agents and subagents](../customization/agents-and-subagents.md#rebuilding-a-session-context).

## Sessions

**Settings → Sessions & work → Sessions** (`/settings/sessions`) has five cards: **New conversations**, **Titles**, **Agent questions**, **Background work**, and **Archive**. **Sessions & work → Workspaces** opens a separate page. Background-task limits, Bash task timeouts, and policy for unfinished work are under [Engine parameters](#engine-parameters), with fields stored under [`background`](../configuration/config-files.md#background).

**Import history** (`/settings/sessions/import`) opens Kiki's built-in importer, also available from **New session**. No plugin installation or activation is needed for the built-in formats; see [Session history import](../customization/plugins.md#session-history-import).

**Manage archived conversations** on `/settings/sessions` opens `/archived` for browsing, searching and reading archived conversations. It also offers permanent deletion of one conversation or all archives in the current connection's home, with confirmation and per-item failure recovery. See [Archive management](./sessions.md#gui-session-recovery-and-activity) for deletion scope.

**Session titles** on `/settings/sessions` also edits the instruction used to write automatic titles. The card names whether the built-in or custom instruction is active; **Show** reveals the server's built-in text as a read-only reference. Edit **Your instruction** and save, or choose **Restore the built-in default** to remove your override. Saving an empty instruction also restores the default. A failed save keeps your draft. These actions preserve the title model, selected moments and automatic-title switch, affect the next title request, and leave existing titles unchanged. See [`session_title`](../configuration/config-files.md#session-title).

### Effective prompts

In a session, open the header's **⋯ → Effective prompts**. The drawer opens independently of the right rail, including on narrow screens, and shows the current agent identity, profile, model and executor, the prompt channels and their source order, field overrides with the reason for each, file locations, and the cognition-anchor scope.

The binding and disk revisions help you spot which source files changed. To actually reload the session's prompt sources, use [Rebuild context](../customization/agents-and-subagents.md#rebuilding-a-session-context) once the session is idle. **Check all branches** is a separate action that inspects the configured common, main-agent and independent-agent prompt files without switching the current identity.

### Cockpit

On desktop-width screens, **Standard / Cockpit** in the right-panel header switches the panel between its normal width and a wide one that takes over the preview space. The conversation and composer stay in the main column either way, and **Standard** or **Exit cockpit** puts the previous preview content, tabs, draft and width back. Opening a file, an agent detail or a skill preview also leaves cockpit.

## Usage

Open **Usage** in the sidebar (`/usage`). The tabs are **Live**, **History**, **Quotas**, and **Export**, in that order. With no history filter and no `panel=` choice, the page opens **Live**. An address that already filters history, or `panel=history`, opens **History**; `panel=realtime` opens **Live**. The old `/usage?panel=limits` address redirects to **Models → Defaults → Concurrency limits** (`/settings/ai?tab=defaults#st-card-concurrency`).

- **Live:** model requests and live agents appear as two vertically arranged groups. The model-request group leads with running and queued totals across this service and a **By dimension** switch for model, provider or role; waiting rows name the blocking rule IDs with elapsed queue time. Agent details show main, subagent and independent execution counts, with breakdowns by executor, profile, model or role. If the connection fails, the last counts are marked stale. When concurrency rules limit requests, Live shows the rule count and links to the **Concurrency limits** card under **Models → Defaults**. Add or edit rules there, choose a model or provider target, and set a shared or per-session cap. The switch pauses a rule without deleting it; saving applies rules to new and queued requests without stopping active streams. Above the request list, **[Local heavy tasks](#local-heavy-tasks)** reports the queue. A session's own panel lists only that session's commands; **Open in Live** carries no session, so it opens this service-wide list, where commands in private, ephemeral, delegation-seat or unloaded sessions are counted but not listed. Add `session_id=<id>` to the address to filter the list to one session; a private session is then listed, while one that is no longer loaded stays absent.
- **History:** costs and token usage for a date range, defaulting to today. Follow a trend bar to its consumption sources, then open session records and recorded turns on demand; filters stay with the view. Previous-period comparisons are read only when requested. Token usage and cost have separate completeness indicators; **Data reliability** distinguishes unknown accounting from empty ranges. Existing filtered usage links open History. See [Usage statistics](./sessions.md#gui-usage-statistics).
- **Quotas:** balances, credits, usage windows and other metrics reported by configured providers and services, separate from Kiki's local usage accounting. Cards show the source account, status and available meters. A source that requires authentication offers the appropriate sign-in or settings action. Signing in rereads the account and locally cached quota status without querying the vendor or turning on a paused check. Use **Refresh quotas** to refresh eligible sources, or a card's refresh action for one source. Missing or unsupported metrics are not treated as a zero balance.
- **Export:** destinations that receive this server's own usage. Three kinds are available: **vibefriends.com**, **Kiki webhook**, and **Script**. Only the model, the UTC half-hour, the four token counts, quality and cost go out — never a prompt, answer, title, workspace name or path.

  A **vibefriends.com** destination signs in from the page itself. When automatic upload is checked, press **Agree, sign in and enable** and a successful sign-in applies the current scope and schedule. When it is unchecked, sign-in only saves the credential and does not enable upload; a failed sign-in never enables it. No address, client id, key or storage choice is needed. Kiki saves the credential on the connected server, using its system keyring or, if unavailable, a private file protected by filesystem permissions rather than encryption at rest. The saved connection survives a restart. If saving fails, use **Try again**; the previous credential is kept. To supply your own endpoint or key, choose **Kiki webhook** instead.

A **Kiki webhook** destination takes your own HTTPS endpoint, with `none`, `bearer`, or `hmac` authentication and optional gzip. A secret is stored either in the system keyring or, if you choose that explicitly, in a private file on the server — the keyring is not silently substituted if it fails, and the file is protected by filesystem permissions rather than encrypted at rest.

External sync needs no experimental switch; without a destination nothing is sent. New destinations start with automatic upload checked and a two-hour schedule. Saving with it checked via **Agree and save** is the one-time agreement for the current destination and scope; preview is optional. Uncheck it and save to disable. Routine syncs and schedule-only edits for the same destination reuse that agreement.

Widening the range, changing the receiver, or changing to a credential whose identity cannot be proven the same requires another explicit **Agree and save**. An already disabled destination stays disabled when you edit it unless you explicitly enable it. **Pause**, and **Disable sync** on a vibefriends.com destination, turn sending off (`enabled` false, state `disabled`, no next time) while keeping the queue and signed-in account. Removing asks whether to discard queued batches and deletes the stored credential; asking the service to delete what it already holds is a separate action.

On upgrade, an explicit off choice for the retired `usage_export` flag pauses existing destinations once, keeping their consent and queued data; resume each destination when you want it to send again. See [`kiki usage-export`](../reference/command.md#kiki-usage-export) for the command-side equivalent.

A **Script** destination runs your command as your own OS user with your ordinary permissions — it can read files and reach the network on its own, and this is not a sandbox. Kiki writes only the content-free batch to its stdin and reads a receipt from its output.

For a request that looks stuck, open **Live** and its waiting rows before changing a limit. A queued row names the local rule blocking it, and a provider HTTP 429 is diagnosed from the provider's own error — a full local queue, a timeout and a rejection each need a different fix. [`request_governance`](../configuration/config-files.md#request-governance) has the fields, examples and error codes. The rules cover the model requests this service sends itself: when you run a turn on Codex, Claude Code, or Grok Build as the engine, those requests are the engine's own and are not counted here, while an external tool calling back into Kiki for a native request is.

## CLI counterpart

The TUI has no **Settings** dialog. Terminal-side preferences (theme, editor, and the rest) are configured in `tui.toml` or with the interactive `/config`, `/theme` and `/editor` commands — see [`tui.toml`](../configuration/config-files.md#tui-toml). Agent and runtime settings live in `config.toml`.
