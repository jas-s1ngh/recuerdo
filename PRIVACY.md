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

## The only thing Recuerdo writes to Jira

The **Load sample data** button creates four clearly labelled sample issues (label `recuerdo-demo`), as the person who clicks it, and only when they click it. Nothing else is written to Jira.

## Security

Traffic between Atlassian Forge and our function uses HTTPS and a shared secret that is stored as an encrypted Forge variable. Access to Jira data uses Atlassian's permission model.

## Your choices

Remove the app at any time from Manage apps. Stored items expire automatically as shown above. To ask a question or request deletion, contact us using the link at the top.

## Changes

If this policy changes, the updated version will be published here with a new date.

## Contact

Questions about this policy: **jaskiratsinghs650@gmail.com**
