---
title: Character
description: Someone the player can meet, unlock, or play as.
created_at: 2026-12-20
defines: character
fields:
  image: { kind: media }
  role: { kind: text }
  status:
    kind: choice
    options: { playable: green, unlockable: amber, met in the story: neutral }
  home: { kind: link }
  guild: { kind: link }
  mentor: { kind: link, to: character }
  chapter: { kind: number, label: First appears in chapter, section: Story }
  allies: { kind: links, to: character, section: Story }
navboxes:
  - { title: Sells, from: item, via: sold by, sortBy: cost }
  - { title: Apprentices, from: character, via: mentor }
---

Use this type for a named person in Lanternfall. Give crowds and unnamed guild members a line on their guild's page instead.

Link `home` to the district's own page once it has one, and to [[Vessa]] until then.
