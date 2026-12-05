Certificados **autoassinados, só para testes de mTLS (F-36)**, válidos por 100 anos. Não use em nenhum outro lugar.

- `test-ca.crt`: CA que assina `client.crt` (CN=svc-billing, O=Acme) e `client2.crt` (CN=svc-reports, O=Acme).
- `other-ca.crt`: outra CA, que assina `intruder.crt` (CN=intruder, O=Evil).
- O servidor usa `../tls/default.*` (CN=localhost).

Gerados com `openssl req -x509` / `openssl x509 -req` (EC P-256, clientAuth). As chaves das CAs não são
guardadas (exceto a da `test-ca`, usada só para assinar novos clientes de teste).
