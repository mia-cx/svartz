---
"svartz": minor
---

`svartz import` can turn a wiki's infoboxes into page type fields. The mapping file ties a template to a page type and each parameter to a field, with the kind it's read as: dates become ISO dates, numbers lose their separators, and names of articles become links. This holds for every edit in the history. What a field can't hold stays in the article, and the report lists it.
