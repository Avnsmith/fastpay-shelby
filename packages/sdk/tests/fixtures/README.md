# Test Certificate Fixtures

The private key (`key.pem`) and certificate (`cert.pem`) in this directory are non-sensitive and used exclusively for local, isolated HTTPS integration tests.
They are self-signed for `localhost` and include a `Subject Alternative Name` (`DNS:localhost`).
Do not use these credentials in any production configuration.
