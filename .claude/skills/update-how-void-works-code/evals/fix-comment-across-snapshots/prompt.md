---
tags: [skill-creator]
max_turns: 150
timeout_seconds: 3600
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

pages-server.tsx のコメント「簡単のため、全部描画し終わるのを待ってから文字列にする（Void はストリーミングで返す）」を、「簡単のため、描画がすべて終わるのを待ってから文字列にする（Void は待たずにストリーミングで返す）」に直してください
