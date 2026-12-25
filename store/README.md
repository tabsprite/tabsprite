# Chrome Web Store listing

What to enter in the [developer dashboard](https://chrome.google.com/webstore/devconsole). Keep it true: the store compares it with the extension and with [PRIVACY.md](../extension/PRIVACY.md), so a change to permissions or to what data leaves the browser changes this file too.

## Package

Upload `chrome-web-store-<version>.zip` from the **Release** workflow run of the tag (Actions → the run → Artifacts → `chrome-web-store`). GitHub wraps it in a zip of its own: unpack that one first. The zip on the release page does not work here, since it has a folder around the files. Every upload needs a higher version than the last.

## Store listing

- **Name and summary** come from the manifest, in three languages.
- **Category:** Workflow & Planning
- **Languages:** English (default), Chinese (China), Chinese (Taiwan)
- **Store icon:** `extension/public/icon-128.png`
- **Screenshots, in this order:** `images/1-answer.png`, `2-ask-first.png`, `3-telegram.png`, `4-providers.png`, `5-chatgpt-plan.png`. They show the real extension with a scripted model on a made-up shop. The QR code in the third opens this repository.
- **Small promo tile:** `images/promo-small-440x280.png`. **Marquee:** `images/promo-marquee-1400x560.png`
- **Homepage URL:** `https://github.com/tabsprite/tabsprite`
- **Support URL:** `https://github.com/tabsprite/tabsprite/issues`
- **Contact email** (on the account page of the dashboard; the store shows it): `support@tabsprite.com`
- **Mature content:** no

### Description, English

```text
TabSprite is an AI agent that works in your own Chrome. Tell it what you need, in the side panel or from your phone over Telegram. It reads pages, clicks, types and moves between tabs, and comes back with the answer.

WHAT IT DOES
• Finds and compares things across pages, and answers in text or tables
• Fills in forms and works through steps on websites
• Works in the tabs you are signed in to, so there is no other browser to set up
• Saves the tasks you repeat as shortcuts

FROM YOUR PHONE
Connect your own Telegram bot by scanning a QR code. Send a task, watch its progress, answer the agent's questions, and get the result in the chat. Each Telegram thread keeps its own conversation. Send /model to switch models or adjust reasoning effort where supported. Send /shot to see the page. Only your Telegram account can use the bot. Chrome must be open and the computer awake.

YOU STAY IN CONTROL
• In Ask mode, the default, it asks before a change it detects, such as submitting, sending, deleting or uploading
• Payments, passwords and granting access are left to you, at the computer
• When it can't tell whether a step is a payment or grants access, it asks you first
• You can block any site, and stop a task at any time
Detection is best effort: an AI can make mistakes, so watch what it does.

USE YOUR CHATGPT PLAN OR GOOGLE ACCOUNT (EXPERIMENTAL)
On a Mac with Apple silicon, tasks can run on your ChatGPT plan, or on your Google account through Google's Antigravity CLI, with no API key. Both work from the side panel and from Telegram, within the limits of your plan or account. They need TabSprite Helper, a free program for your Mac: Settings has the download and the steps. Your sign-in stays on your Mac, outside Chrome.

YOUR MODEL, YOUR DATA
You can also use your own key for Anthropic, OpenAI, Google, OpenRouter or another compatible service, or a local model with Ollama or LM Studio. Your provider may charge you. Page content goes from your browser straight to the provider you choose, or through TabSprite Helper on your Mac for a ChatGPT plan or Google account. There is no TabSprite account, and no analytics.

Telegram is optional. If you connect it, tasks and results pass through Telegram, whose bot chats are not end-to-end encrypted. Connecting with a QR code uses a small service of ours that hands over the bot's token; you can paste a token yourself instead.

WHY IT NEEDS BROAD PERMISSIONS
The agent reads and operates the pages you ask it to work on, whichever site they are on. Chrome shows a bar saying that TabSprite is debugging the browser while it works: that is how it clicks and types.

TabSprite is open source (Apache-2.0) and based on Nanobrowser. It is not affiliated with Telegram or any model provider.
https://github.com/tabsprite/tabsprite
```

### Description, Chinese (China)

```text
TabSprite 是在你自己的 Chrome 里工作的 AI 智能体。在侧边栏里，或者用手机通过 Telegram，告诉它你要做什么。它会阅读网页、点击、输入、切换标签页，然后把结果告诉你。

它能做什么
• 跨网页查找和比较，用文字或表格回答
• 填写表单，完成网站上的多步操作
• 直接使用你已登录的标签页，不用另外设置浏览器
• 把常做的任务存成快捷指令

用手机发任务
扫码即可连接你自己的 Telegram bot。发送任务、查看进度、回答它的提问，结果直接发回聊天。每个 Telegram 话题都有独立的对话记录。发送 /model 可以切换模型，或为支持的模型调整推理强度。发送 /shot 可以看到当前网页。只有你的 Telegram 账号能使用这个 bot。Chrome 必须开着，电脑不能休眠。

由你掌控
• 默认的“询问”模式下，检测到提交、发送、删除、上传等更改时，它会先问你
• 付款、密码和授权由你在电脑上亲自完成
• 无法判断某一步是不是付款或授权时，它会先问你
• 可以屏蔽任何网站，也可以随时停止任务
检测不能保证万无一失，AI 也会出错，请留意它的操作。

使用 ChatGPT 订阅或 Google 账号（实验功能）
在使用 Apple 芯片的 Mac 上，可以用你的 ChatGPT 订阅来运行任务，也可以通过 Google 的 Antigravity CLI 使用你的 Google 账号，不需要 API 密钥。侧边栏和 Telegram 都支持，用量受你的订阅或账号额度限制。这需要安装免费的 Mac 程序“TabSprite 助手”，设置里有下载链接和步骤。登录信息保存在你的 Mac 上，不会存进 Chrome。

你的模型，你的数据
也可以使用你自己的 Anthropic、OpenAI、Google、OpenRouter 或其他兼容服务的密钥，或者用 Ollama 或 LM Studio 运行本地模型。模型服务商可能会向你收费。网页内容从你的浏览器直接发送给你选择的服务商；使用 ChatGPT 订阅或 Google 账号时，会经过你 Mac 上的 TabSprite 助手。不需要 TabSprite 账号，也没有使用统计。

Telegram 是可选的。连接后，任务和结果会经过 Telegram，而 bot 聊天没有端到端加密。扫码连接会用到我们的一个小服务，由它转交 bot 的 token；你也可以自己粘贴 token。

为什么需要较大的权限
智能体要阅读和操作你让它处理的网页，不论是哪个网站。它工作时，Chrome 会显示“TabSprite 正在调试此浏览器”，因为它就是用这种方式点击和输入的。

TabSprite 是开源软件（Apache-2.0），基于 Nanobrowser。它与 Telegram 及任何模型服务商都没有关联。
https://github.com/tabsprite/tabsprite
```

### Description, Chinese (Taiwan)

```text
TabSprite 是在你自己的 Chrome 裡工作的 AI 代理程式。在側邊面板裡，或者用手機透過 Telegram，告訴它你要做什麼。它會閱讀網頁、點擊、輸入、切換分頁，然後把結果告訴你。

它能做什麼
• 跨網頁尋找和比較，用文字或表格回答
• 填寫表單，完成網站上的多步操作
• 直接使用你已登入的分頁，不用另外設定瀏覽器
• 把常做的任務存成捷徑

用手機傳任務
掃碼即可連接你自己的 Telegram bot。傳送任務、查看進度、回答它的提問，結果直接傳回聊天。每個 Telegram 話題都有獨立的對話紀錄。傳送 /model 可以切換模型，或為支援的模型調整推理強度。傳送 /shot 可以看到目前的網頁。只有你的 Telegram 帳號能使用這個 bot。Chrome 必須開著，電腦不能休眠。

由你掌控
• 預設的「詢問」模式下，偵測到提交、傳送、刪除、上傳等變更時，它會先問你
• 付款、密碼和授權由你在電腦上親自完成
• 無法判斷某一步是不是付款或授權時，它會先問你
• 可以封鎖任何網站，也可以隨時停止任務
偵測無法保證萬無一失，AI 也會出錯，請留意它的操作。

使用 ChatGPT 訂閱或 Google 帳號（實驗功能）
在使用 Apple 晶片的 Mac 上，可以用你的 ChatGPT 訂閱來執行任務，也可以透過 Google 的 Antigravity CLI 使用你的 Google 帳號，不需要 API 金鑰。側邊面板和 Telegram 都支援，用量受你的訂閱或帳號額度限制。這需要安裝免費的 Mac 程式「TabSprite 助手」，設定裡有下載連結和步驟。登入資訊保存在你的 Mac 上，不會存進 Chrome。

你的模型，你的資料
也可以使用你自己的 Anthropic、OpenAI、Google、OpenRouter 或其他相容服務的金鑰，或者用 Ollama 或 LM Studio 執行本機模型。模型服務商可能會向你收費。網頁內容從你的瀏覽器直接傳送給你選擇的服務商；使用 ChatGPT 訂閱或 Google 帳號時，會經過你 Mac 上的 TabSprite 助手。不需要 TabSprite 帳號，也沒有使用統計。

Telegram 是選用的。連接後，任務和結果會經過 Telegram，而 bot 聊天沒有端對端加密。掃碼連線會用到我們的一個小服務，由它轉交 bot 的 token；你也可以自己貼上 token。

為什麼需要較大的權限
代理程式要閱讀和操作你讓它處理的網頁，不論是哪個網站。它工作時，Chrome 會顯示「TabSprite 正在對這個瀏覽器進行偵錯」，因為它就是用這種方式點擊和輸入的。

TabSprite 是開源軟體（Apache-2.0），以 Nanobrowser 為基礎。它與 Telegram 及任何模型服務商都沒有關聯。
https://github.com/tabsprite/tabsprite
```

## Privacy practices

### Single purpose

```text
TabSprite is an AI agent that carries out the user's tasks in the user's own browser. The user gives a task in the side panel, or from their own Telegram chat, and the agent reads and operates web pages to do it and reports the result.
```

### Permission justifications

| Permission | Justification |
| --- | --- |
| `debugger` | The core of the extension. The agent reads a page's structure and clicks, types and takes screenshots through the Chrome DevTools Protocol, including in cross-origin frames, which content scripts cannot do reliably. It attaches only to tabs of a task the user started. |
| Host permissions (`<all_urls>`) | The user decides which site a task is about, so the sites cannot be listed in advance. Also needed to reach the model provider the user sets up, which can be any address, including a local server. Users can block sites in Settings. |
| `tabs` | To open, select and close the tabs of a task, and to show the user and the agent their titles and sites. |
| `sidePanel` | The main interface: the chat beside the page. |
| `storage` | Keeps settings, provider keys, site rules and the Telegram connection in the browser. |
| `unlimitedStorage` | Conversations with attachments and screenshots are kept locally and can pass the normal quota. |
| `webNavigation` | To notice when a page of a task opens a new tab, so the agent can follow it, and to show the border again after a page loads. |
| `scripting` | Draws a border around the pages the agent is working on, so the user sees where it acts. The function is part of the package. |
| `alarms` | If the user connected a Telegram bot, checks it for new messages every 30 seconds. While a task is unfinished, an alarm lets the extension find and resume it after Chrome stopped the service worker. |
| `offscreen` | Creates blob URLs for files the agent made, so that `chrome.downloads` can save them. A service worker cannot create blob URLs. The document is opened with the reason `BLOBS` and closed when the download ends. |
| `contextMenus` | One item on selected text: "Ask TabSprite about this". |
| `tabGroups` (optional) | Names and colours the tab group of a task. Asked for only when the user turns it on. |
| `notifications` (optional) | Tells the user that a task is done or needs them. Asked for only when the user turns it on. |
| `downloads` (optional) | Saves files the agent made, such as a table, to the user's Downloads folder. Asked for only when the user allows it. |
| `downloads.open` (optional) | Opens a file the agent saved when the user clicks Open on it. Asked for only when the user allows it. |
| `nativeMessaging` (optional) | Connects to TabSprite Helper, a program the user installs on their Mac, which signs in to ChatGPT, keeps the credentials outside Chrome and passes a task's requests to OpenAI when the user chose a ChatGPT plan model. The helper can also install Google's Antigravity CLI, start its sign-in when the user asks, and run a task on it when the user chose a model of their Google account. Asked for only when the user clicks **Connect TabSprite Helper**. |

Settings links to the helper package in the latest GitHub release. Submit a version with `nativeMessaging` only after a release with the signed package is published as Latest.

### Remote code

The dashboard does not always ask. If it does:

**No, I am not using remote code.** All code is in the package. The model's answers are data: they choose from a fixed set of actions, and the agent has no tool to run page script.

### Data usage

Tick these. The store counts data that leaves the browser, also when it goes to a service the user chose.

| Type | Why |
| --- | --- |
| Personally identifiable information | The Telegram name, username and ID, when connecting with a QR code. The OpenAI account identity, its email address and local registration identifiers, when signing in to a ChatGPT plan through the helper. The email address of a Google account signed in to through the helper. Settings shows both addresses; they stay on the computer. Pages can contain names and addresses. |
| Authentication information | The user's own API keys, and the bot's token. The ChatGPT session credentials, which TabSprite Helper keeps on the Mac, outside Chrome, and sends only to OpenAI. |
| Personal communications | If a task is about email or messages, their text goes to the model provider. Telegram messages to the bot. |
| Web history | The addresses and titles of a task's tabs go to the model provider. |
| Website content | The text and pictures of the pages of a task. They go to the model provider, through TabSprite Helper for a ChatGPT plan or Google account model. With a Telegram bot, a picture of the page goes to the chat when the user sends `/shot`, and with the question whether a step pays for something or grants access, unless the user turned that off. |

When the user sends `/model`, the reply to Telegram includes configured model names, provider names when needed, and reasoning effort settings where supported. The menu excludes API keys.

Don't tick: health information, financial and payment information, location, user activity. TabSprite does not set out to collect these, and hides payment-card fields from the model. A page the user gives it can still contain them, as website content.

Certify all three statements: no sale or transfer to third parties outside the approved use cases, no use unrelated to the single purpose, no use for creditworthiness or lending. The first holds because data goes only to the AI provider, including OpenAI or Google through TabSprite Helper, and the Telegram bot the user set up, to do the user's task, which the [Limited Use policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use) allows. Our pairing service gets the Telegram account and the bot's token to connect them, and passes them to nobody but the user's browser. The table at the top of PRIVACY.md has the same five types.

User activity stays unticked because the extension has no code that records the user's own typing, clicks, scrolling or mouse. Location stays unticked because it never reads a position or looks up an IP address; the AI provider is told the browser's time zone, which the policy says.

**Privacy policy URL:** `https://github.com/tabsprite/tabsprite/blob/main/extension/PRIVACY.md`

## Distribution

Free, all regions. Visibility is **Public**.

## Test instructions

```text
The password field above is a Google Gemini API key.

1. Toolbar icon > side panel > Settings > Providers > Add a provider > Google Gemini. Paste the key, Save key.
2. Add a model: gemini-3.5-flash-lite, click Add.
3. Open any web page and the side panel. Ask: "Summarize this page".
4. On a page with a form, ask it to fill in and send it. It asks before it submits.

Optional: Settings > Telegram (needs a phone); Settings > ChatGPT plan or Google account (needs a Mac and an account).
```

At most 500 characters. The username field says `Google Gemini API key`, and the key goes into the password field, never into this file. Use a key from a project of its own, without billing: Google's limits count per project. Delete the key after the review.
