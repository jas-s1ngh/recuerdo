# Testing Recuerdo (Judge & Reviewer Guide)

This guide walks through testing **Recuerdo** in a Jira Cloud site after installing the app.

---

## 1. Open the Recuerdo Overview Page & Load Sample Data

1. In Jira, open **Apps → Recuerdo** from the left sidebar.
2. Click **Load sample data**.
   - Recuerdo creates four clearly labelled (`recuerdo-demo`) issues in a project you have permission to create issues in:
     - Three resolved issues with realistic investigation comments (two linked to each other, and one covering a `"401 errors"` story).
     - One still-open issue.
   - This runs as your signed-in Jira user and never creates duplicates if clicked again.
3. Verify the **Recuerdo** page updates with **Still open**, **Needs a look**, and **Resolved** counts and issue rows.

---

## 2. Test the Issue Panel & Citations

1. Open any of the created `recuerdo-demo` issues (or any existing issue in your site).
2. In the issue view, click **Recuerdo** under the issue apps/panel section.
3. Verify:
   - **AI Explanation & Inline Citations:** Recuerdo synthesizes the resolution (or current state if still open) with color-coded inline citation pills (e.g. `[1]`, `[2]`, or merged `[1][2]`).
   - **Citation Inspection Modal:** Click any citation pill to view the exact source quote, why it was cited, and the deep link (**View in Jira**, **View in Confluence**, or **View in Bitbucket**).
   - **Sources Filter:** Click **Sources** to toggle individual source categories (Issue description, Comments, Attachments, Status changelog, Confluence pages, Linked issues, Bitbucket PRs) and click **Refresh** to regenerate from only the selected sources.
   - **In-Panel Q&A:** Ask a follow-up question in the panel chat box (e.g., `"What was the root cause?"` or `"What is blocking this?"`) and confirm it answers with citations.
   - **Overview Sync:** Return to **Apps → Recuerdo** and click **Refresh**—the issue now shows Recuerdo's one-line summary.

---

## 3. Test the Rovo Agent (`Recuerdo`)

1. Open **Ask Rovo** (top navigation bar in Jira) and select the **Recuerdo** agent.
2. Try both lookup modes:
   - **By issue key:** `"Why was <ISSUE-KEY> resolved?"` (using one of the created sample issue keys).
   - **By description (no key):** `"What happened with the 401 errors?"` — Recuerdo searches issues you can see, lists candidate matches, and lets you confirm.
3. Verify that Rovo replies with a plain-language summary ending with a link to the issue and a pointer to the **Recuerdo** issue panel.

---

## 4. Run Automated Tests Locally

```bash
npm install
npm test
npm run lint
```

- `npm test` runs the 112-test suite (`test/run-tests.mjs`) covering content fingerprinting, citation grouping, comment windowing, Confluence/Linked-Issue/Bitbucket PR parsing, Rovo agent permission & injection guards, sample data creation, overview grouping, privacy/TTL rules, and per-viewer visibility checks.
- `npm run lint` runs ESLint across `src/**/*`.
