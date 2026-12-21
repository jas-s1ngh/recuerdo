# Recuerdo — Privacy Policy

_Last updated: December 2026. Recuerdo is a prototype built for Atlassian Codegeist 2026._

Recuerdo is an app for Jira Cloud, built on Atlassian Forge, that explains why a Jira issue was resolved or where it stands. It is made and run by Jarnail Singh, an independent developer ("we").

**Contact:** open an issue at https://github.com/jas-s1ngh/recuerdo/issues

## What Recuerdo reads

Only when someone uses it (opens the Recuerdo panel on an issue, asks the in-panel question box, asks the Rovo agent, or opens the Recuerdo page), Recuerdo reads, **as that person**, Jira content they are already allowed to see:

- the issue's title, description, comments and status history
- text attachments
- linked issues, linked Confluence pages, and linked **public** Bitbucket pull requests

Recuerdo never reads anything a person's own Jira permissions would not let them open. Stored explanations and chat answers record which linked issues, Confluence pages and pull requests they used, and are shown only to people who can see all of them.

## Where that content goes

- **Atlassian (Forge and Rovo).** Recuerdo runs on Atlassian Forge. Messages you type into Rovo chat are handled by Atlassian Rovo under Atlassian's terms; Recuerdo's action receives the text of your message.
- **Our AWS Lambda and AWS Bedrock.** To write an explanation, or to work out which issue you mean, Recuerdo sends the relevant issue text (and, for the agent, your message) over HTTPS to a function we run on Amazon Web Services. It calls AWS Bedrock to generate the answer. We do not use your content to train models, and we do not store the prompts or answers in our own systems. The function keeps only operational logs (which model answered, timings and error messages).
- **Bitbucket.** To show a linked public pull request, Recuerdo requests that pull request from Bitbucket's public API.

We do not sell data and we do not share it with anyone else.

## What Recuerdo stores

Recuerdo stores the following in Forge storage for your Jira site:

| What                                                                                            | How long                 |
| ----------------------------------------------------------------------------------------------- | ------------------------ |
| The explanation it generated for an issue (it can contain names that appear in your issue text) | 24 hours                 |
| Details of a linked public pull request                                                         | 24 hours                 |
| The shared question-and-answer chat in the issue panel (it does **not** record who asked)       | 7 days                   |
| Which sources are switched on for an issue                                                      | Until the app is removed |

Recuerdo does **not** store user names, email addresses or Atlassian account IDs.

## What Recuerdo writes to Jira and Confluence

The only things Recuerdo writes are your **stars** (below), the demo data created by the welcome screen (on first use) and the secondary **Load sample data** action (available afterwards as a fallback): ten clearly labelled sample issues (label `recuerdo-demo`) with comments, status transitions and links between them, in a **dedicated project created for this purpose**, plus — on a best-effort basis, since Confluence may not be available on every site — a Confluence page or two for them to link to. The sample-data action itself runs as the person who clicks it, and only when they click it.

Creating the dedicated project, and the Confluence space and page, is the one exception to "runs as the person who clicks": Jira and Confluence both require site-administrator permission to create a project or a space, which the person clicking the welcome screen may not personally hold. For those two actions only, Recuerdo acts with its own app identity instead. It does not use this identity to read, change or delete anything else; the sample issues created inside that project are still created as the signed-in person, exactly as they always have been.

**Stars.** When you click a star (☆) on a project or an issue in the overview, Recuerdo saves the project or issue keys you starred (for example `RD` or `RD-3`, nothing else) on **your own Jira user profile**, as a Jira user property named `recuerdo-stars`. It is written and read as you, only when you click a star or open the overview, and it is kept by Jira, not in Recuerdo's storage, which is why Recuerdo still stores no account IDs. Un-star an item to remove it from the list.

## Security

Traffic between Atlassian Forge and our function uses HTTPS and a shared secret that is stored as an encrypted Forge variable. Access to Jira data uses Atlassian's permission model.

## Your choices

Remove the app at any time from Manage apps. Stored items expire automatically as shown above. To ask a question or request deletion, contact us using the link at the top.

## Changes

If this policy changes, the updated version will be published here with a new date.

## Contact

Questions about this policy: **jaskiratsinghs650@gmail.com**
