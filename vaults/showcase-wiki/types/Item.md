---
title: Item
description: Something a keeper can carry, place, or trade.
created_at: 2026-12-20
defines: item
fields:
  image: { kind: media }
  rarity:
    kind: choice
    options: { common: neutral, uncommon: teal, rare: violet }
    required: true
    category: "{value} items"
  cost: { kind: number, label: Cost in coins }
  sold by: { kind: links, to: character }
  added: { kind: date, section: Release }
  patch notes: { kind: url, section: Release }
---

Use this type for one item, not a family of them. Prices are the Normal setting's; see [[oil-economy|the oil economy]] for how they move. A lantern has [[types/Lantern|a type of its own]].
