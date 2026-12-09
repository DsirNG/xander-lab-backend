# Python code sandbox service

Private, network-isolated Python execution service for DinQorAI Agent document, PDF, spreadsheet, chart, and image processing. The Agent Worker verifies attachment ownership in D1, reads original bytes from storage, sends bounded bytes to this service, feeds any `/work/inspect` preview images back into the model's visual loop, and uploads `/work/output` deliverables to Alibaba OSS.

## Deploy on `dxd`

Copy this directory to your Linux Docker host, configure a random `CODE_SANDBOX_TOKEN` in `.env`, and start the internal container:

```bash
docker compose -p dinqor-sandbox up -d --build
```

The container exposes no host port, runs with a read-only root filesystem, has `internal: true` networking (zero outbound internet access), scrubs `CODE_SANDBOX_TOKEN` from process environment at boot, and drops each execution slot to a distinct unprivileged UID (`60001..60004`) with empty capability sets and `PR_SET_NO_NEW_PRIVS`.

Attach your reverse proxy container to the internal network:

```bash
docker network connect dinqor-sandbox_sandbox <nginx-container>
```

Configure an HTTPS reverse proxy location (can share the internal container gateway domain alongside `/v1/convert` and `/v1/render`):

```nginx
location = /v1/sandbox/info {
    limit_except GET { deny all; }
    proxy_pass http://code-sandbox:8080;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_connect_timeout 5s;
    proxy_read_timeout 15s;
    access_log off;
}
location = /v1/sandbox/execute {
    limit_except POST { deny all; }
    client_max_body_size 36m;
    proxy_pass http://code-sandbox:8080;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_connect_timeout 5s;
    proxy_read_timeout 75s;
    proxy_send_timeout 75s;
    access_log off;
}
```

In the DinQorAI Admin Console (`Services -> code-sandbox`), configure `CODE_SANDBOX_URL` (HTTPS origin only) and `CODE_SANDBOX_TOKEN`, then run the one-click sandbox verification test.

## Verify locally

```bash
python -m unittest test_sandbox test_http
```
