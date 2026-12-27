# gpu_takip

A JavaScript tool that tracks graphics card prices on Amazon Türkiye and watches for a target price.

> Early-stage project, under active development.

## Why

GPU prices change often. Instead of checking product pages by hand, gpu_takip aims to tell you when a card reaches the price you want.

## Tracked models

- RTX 4070
- RTX 4070 Super
- RTX 5070
- RTX 5070 Ti

## How it works

A serverless function reads Amazon Türkiye offer listings (including used and Warehouse offers) for the products in `products.js`. When an offer is at or below the target price, it sends a Telegram message. Upstash Redis prevents repeat alerts for 24 hours.

## Setup

1. Fork the repository and deploy it to [Vercel](https://vercel.com).
2. Set these environment variables:

| Variable | Purpose |
| --- | --- |
| `KV_REST_API_URL` | Upstash Redis REST URL |
| `KV_REST_API_TOKEN` | Upstash Redis REST token |
| `TELEGRAM_BOT_TOKEN` | Telegram bot token |
| `TELEGRAM_CHAT_ID` | Chat that receives alerts |
| `CRON_SECRET` | Protects the endpoint |

3. In `products.js`, set `name`, `asin` and `target` for each product.
4. Schedule a cron job that calls the function with the header `Authorization: Bearer <CRON_SECRET>`.

## Disclaimer

For personal and educational use. Amazon may restrict automated access, so check its terms of use before running this tool. Prices shown may be out of date.

## Contributing

Issues and pull requests are welcome.

## License

MIT
