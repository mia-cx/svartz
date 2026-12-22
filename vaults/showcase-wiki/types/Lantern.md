---
title: Lantern
description: An item that lights a district.
created_at: 2026-12-22
defines: lantern
extends: item
fields:
  rarity: { options: [uncommon, rare] }
  burn time: { kind: text, required: true }
  glass: { kind: colour, label: Glass colour }
  upgrades:
    kind: records
    fields:
      name: { kind: text, required: true }
      cost: { kind: number, label: Cost in coins }
      effect: { kind: text }
      fitted by: { kind: link, to: character }
---

Use this type for anything a keeper lights. List upgrades in the order the player can buy them.
