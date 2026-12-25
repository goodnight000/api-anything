# Website API discovery records

These reports record public-read qualification, source bounds and failed approaches. They describe observations on their stated dates, not current website health or a promise of endpoint stability. Source-only maps and unsuccessful candidates are not working APIs.

The [2026-10-28 depth coverage](depth-coverage.md) lists the operations added after PR #65, the report behind each and the remaining limits.

The user stopped discovery on 2026-10-28. The continuation schedule is disabled, all saved brand and host stops remain in force, and no further website requests were made while preparing this follow-up. Earlier reports' proposed next steps, resource policies and unpublished status describe their original runs; they do not authorize new work.

Caller contracts are in `sites/<site>.md`. Raw captures, response bodies, session values and profiles remain in ignored local evidence directories. Published reports retain source URLs, hashes, field interpretations, qualification limits and receipt defects.

## Sites screened in October 2026 and left without a spec then

- Argos and Currys answered the first request with HTTP 403. Tasty, Flipkart, Coles, Vrbo and Meesho were stopped at an access control.
- Temu showed no access control, but one retained example was a loading skeleton and the other an unavailable product.
- The Woolworths stop rests on indexed evidence of authentication for delivery fields, not on a blocked public catalog. The Lazada stop rests on indexed evidence of a challenge flow, not on a live answer.
- Trivago documents a free official MCP server that needs no key, and Trainline a ChatGPT app for routes. Neither was run.

## Official interfaces of sites that have a spec

- Disney+: the [Media Metadata Feed specification](https://specs.disneystreaming.com/media-metadata-feed/spec.html), for streaming-service partners.
- Netflix: the [engagement report](https://about.netflix.com/en/news/what-we-watched-the-second-half-of-2025?pubDate=20260124), for historical viewing figures.
- edX: the [Discovery service](https://edx.readthedocs.io/projects/edx-discovery-api/en/latest/intro_edx_apis.html) and the [Course Catalog API](https://course-catalog-api-guide.readthedocs.io/en/latest/course_catalog/overview.html). The catalog API needs [Enterprise credentials](https://business-support.edx.org/hc/en-us/articles/360005421553-4-1-Get-your-Enterprise-API-credentials).
- Khan Academy: a bounded search on 2026-10-26 found no documented anonymous catalog API, feed or MCP server, which does not prove that none exists. An [engineering post](https://blog.khanacademy.org/technical-choices-behind-a-successful-rewrite-project/) describes a Go and GraphQL backend but documents no supported endpoint. The [status API](https://status.khanacademy.org/api) seems to cover service health only; it was seen in search results, not opened. A [help-center thread](https://support.khanacademy.org/hc/en-us/community/posts/360073275571-Connecting-to-Khan-Academy-post-API-decommissioning) about the API's decommissioning is written by users and is not policy.
- KAYAK: an official API catalog overlaps search and static destination data. How to get access, and whether it works, was not resolved.
