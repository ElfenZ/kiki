---
"@kiki/cli": patch
---

Editing and regenerating keep the existing busy-session rejection by default. `stop_active_work: true` opts REST clients into stopping current work before rewriting; the GUI uses this option for both actions. An unchanged active Goal resumes after an accepted rewrite.
