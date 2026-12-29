# Ballena

A Chrome extension that does things in your browser for you. Open the side panel, say what you want in your own words, and it reads the page, clicks, types and opens sites until it is done. It uses DeepSeek with your own API key.

This is an unofficial project, not affiliated with DeepSeek.

## Install

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose the `extension` folder of this project.
3. Click the puzzle icon in the toolbar, pin **Ballena**, and click it. The side panel opens.
4. Create an API key at [platform.deepseek.com](https://platform.deepseek.com/api_keys) and paste it in the panel.

Chrome 125 or newer. After changing the code, press the reload button of the extension in `chrome://extensions`.

## Use

Type what you want, for example:

- `Find wireless headphones under $50 and tell me the three best rated`
- `Summarize this page`
- `Fill in this form with my name and city: Ana, Lima`

You see each step as it happens, and **Stop** ends the task. Closing the panel also stops it. While it works, Chrome shows a notice saying that the extension is debugging the browser: that is how it makes real clicks. Cancelling that notice stops the task too.

It opens sites in new tabs, so what you had open stays as it was. You can look at other tabs while it works.

## What it asks before doing

- **Using a site**: the first time on each site, before reading anything. Allow it for the conversation or always. Change it in Settings.
- **Buying, sending, publishing or deleting**: every time. It is detected from the name of the button and from what the model says, in English and Spanish, so it can miss some cases, especially in other languages.
- **Other buttons that submit a form**: every time, unless you choose not to be asked again for that button during the task.

In a test or a form with several pages, it chooses answers and presses Next without asking. It asks before handing it in, and also on Next when the page shows that it is the last question ("Question 40 of 40"). If the page does not show it, a last Next that also hands in the test can go through without asking.

It does not type in password, verification code or card fields, and does not read what they contain. It asks you to fill them in.

## Know the risks

- **It makes mistakes.** Watch what it does, and do not use it with your bank or anything you cannot undo.
- **Websites can contain text that tries to trick it.** The permissions reduce that risk but do not remove it.
- **The text of the pages it reads is sent to DeepSeek**, including private content such as an open email. When the text is not enough, it also sends a picture of one element or of the visible part of the page. Password, code and card fields, and content embedded from other sites, are blacked out in it. Nothing goes anywhere else.
- **The API key is saved in your Chrome profile without encryption.** Use a key just for this, on an account with little balance.

## Cost

You pay DeepSeek for what you use. The panel shows an estimate for each conversation, calculated with the prices of December 2026. Long pages and tasks with many steps cost more.

## Limits

- It reads pages as text and looks at a picture only when it needs one, so it can misread images, and it is not good with maps, drawings or games. V4 Pro cannot see pictures: those steps use Flash.
- It cannot see content that a page embeds from another site, such as some payment forms, nor Chrome's own pages and its extension store.
- It does not choose files or solve captchas.
- Conversations are not saved when the panel closes.

## How it works

| File | What it does |
| --- | --- |
| `extension/page.js` | Turns the page into text with numbered elements, and finds them again to use them |
| `extension/browser.js` | Clicks, types and opens tabs with Chrome's debugger, after checking permissions |
| `extension/agent.js` | The loop: asks DeepSeek for the next step, does it, and sends back the page |
| `extension/api.js` | The connection with DeepSeek |
| `extension/panel.*` | The side panel |

There is nothing to compile or install. To run the test you need Node 22 or newer, OpenSSL and Chrome:

```bash
node tests/e2e.mjs
```

It opens an invisible Chrome with a temporary profile and no internet access, a fake shop, a fake test and a simulated DeepSeek. Its parts run at the same time, each in its own Chrome; `PART=quiz node tests/e2e.mjs` runs just one. It does not use your profile or your key.

## License

[MIT](LICENSE)
