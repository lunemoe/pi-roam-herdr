# Security

## Supported versions

Security fixes are made on the latest released version.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting for this repository if available, or contact the maintainer through GitHub.

Include the affected version, a description of the impact, and minimal steps to reproduce. Do not include real credentials, tokens, or private terminal output.

## Trust boundary

Herdr is a local terminal control plugin. It can read output, send input, start and stop processes, and control panes with the permissions of the Pi Roam and Herdr user. Page routes require an owner session; agent tools are separately enabled and can reach other sessions' panes in the configured Herdr server. Review tool access and Herdr workspace contents before enabling the plugin for untrusted agents.
