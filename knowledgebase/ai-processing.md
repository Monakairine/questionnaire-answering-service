# AI processing

Status: Current
Reviewed: 2026-10-01
Owner: Product engineering

## Feature and provider
The optional AI drafting feature sends the user's question and selected document passages to the fictional model provider Fjord Models. The provider processes these requests in Sweden. Customers can disable the AI feature for their organisation.

## Training and storage
Neither Northstar nor Fjord Models uses customer content to train general-purpose models. Fjord Models processes request content transiently and does not retain prompts or responses after the request completes. Northstar stores saved drafts as customer content under its retention policy. These statements do not mean that Northstar itself stores no AI output.

## Output review
AI drafts can contain errors. The product presents drafts for the user to review and edit before use. A model-generated statement is not proof that the statement is correct.
