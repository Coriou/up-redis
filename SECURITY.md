# Security Policy

## Supported versions

We provide security fixes for the latest [release](https://github.com/Coriou/up-redis/releases/latest).
If you run an older version, check the [changelog](CHANGELOG.md) for a fix.

## Reporting a vulnerability

Please report suspected vulnerabilities privately to **hello@benjsmin.com**.
Keep details out of public issues and pull requests. Include the affected version,
deployment setup, steps to reproduce, likely impact and any suggested mitigation.
Remove credentials and private data from examples and logs.

You should receive an acknowledgement within seven days. Please allow time for a
fix and coordinated disclosure before publishing details.

## Deployment responsibility

Treat anyone with the proxy token as a client of the configured Redis user.
Limit that user’s permissions with Redis ACLs. The proxy blocks some commands to
prevent mistakes, but scripts can invoke commands that the proxy blocks directly.

Use a strong token, terminate TLS at the public edge and restrict network access.
Pin a proxy release and keep the Redis or Valkey backend patched separately.
See [deployment safeguards and scripting controls](README.md#security).
