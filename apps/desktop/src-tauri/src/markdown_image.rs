use base64::{Engine as _, engine::general_purpose::STANDARD};
use reqwest::{
    Client, Url,
    dns::{Addrs, Name, Resolve, Resolving},
    header::CONTENT_TYPE,
    redirect::Policy,
};
use std::{io, net::IpAddr, sync::LazyLock, time::Duration};
use tokio::{net::lookup_host, sync::Semaphore};

const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
const LOAD_ERROR: &str = "The image could not be downloaded.";
const SIZE_ERROR: &str = "The image exceeds the 10 MB preview limit.";
static DOWNLOADS: Semaphore = Semaphore::const_new(4);
static AUTOMATIC_CLIENT: LazyLock<Result<Client, reqwest::Error>> =
    LazyLock::new(|| image_client(true));
static MANUAL_CLIENT: LazyLock<Result<Client, reqwest::Error>> =
    LazyLock::new(|| image_client(false));

fn public_address(address: IpAddr) -> bool {
    match address.to_canonical() {
        IpAddr::V4(ip) => {
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && !matches!(
                    ip.octets(),
                    [0 | 224..=255, ..]
                        | [100, 64..=127, ..]
                        | [192, 0, 0, _]
                        | [192, 88, 99, _]
                        | [198, 18 | 19, ..]
                )
        }
        IpAddr::V6(ip) => {
            matches!(ip.segments(), [0x2000..=0x3fff, ..])
                && !matches!(
                    ip.segments(),
                    [0x2001, 0..=0x01ff | 0x0db8, ..] | [0x2002 | 0x3fff, ..]
                )
        }
    }
}

struct PublicDns;

impl Resolve for PublicDns {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            // Return only the checked addresses to the HTTP client so DNS is resolved once.
            let addresses = lookup_host((name.as_str(), 0))
                .await?
                .filter(|address| public_address(address.ip()))
                .collect::<Vec<_>>();
            if addresses.is_empty() {
                return Err(io::Error::other("The image host has no public address.").into());
            }
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}

fn allowed_url(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http")
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            host.trim_matches(['[', ']'])
                .parse::<IpAddr>()
                .map_or(true, public_address)
        })
}

fn image_client(automatic: bool) -> Result<Client, reqwest::Error> {
    Client::builder()
        .no_proxy()
        .referer(false)
        .dns_resolver(PublicDns)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .redirect(Policy::custom(move |attempt| {
            let same_origin = attempt
                .previous()
                .first()
                .is_some_and(|source| source.origin() == attempt.url().origin());
            if attempt.previous().len() <= 5
                && allowed_url(attempt.url())
                && (!automatic || same_origin)
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
}

#[tauri::command]
pub async fn load_markdown_image(url: &str, automatic: bool) -> Result<String, &'static str> {
    let url = Url::parse(url).map_err(|_| LOAD_ERROR)?;
    if !allowed_url(&url) || (automatic && url.scheme() != "https") {
        return Err(LOAD_ERROR);
    }
    let client = if automatic {
        AUTOMATIC_CLIENT.as_ref()
    } else {
        MANUAL_CLIENT.as_ref()
    }
    .map_err(|_| LOAD_ERROR)?;
    let _permit = DOWNLOADS.acquire().await.map_err(|_| LOAD_ERROR)?;
    let mut response = client.get(url).send().await.map_err(|_| LOAD_ERROR)?;
    if !response.status().is_success() {
        return Err(LOAD_ERROR);
    }
    if response
        .content_length()
        .is_some_and(|size| size > MAX_IMAGE_BYTES as u64)
    {
        return Err(SIZE_ERROR);
    }
    let mime = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|header| header.to_str().ok())
        .and_then(|header| header.split(';').next())
        .map(|mime| mime.trim().to_ascii_lowercase())
        .filter(|mime| {
            matches!(
                mime.as_str(),
                "image/avif"
                    | "image/bmp"
                    | "image/gif"
                    | "image/jpeg"
                    | "image/png"
                    | "image/svg+xml"
                    | "image/webp"
            )
        })
        .ok_or("This image format cannot be previewed.")?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| LOAD_ERROR)? {
        if bytes.len() + chunk.len() > MAX_IMAGE_BYTES {
            return Err(SIZE_ERROR);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_urls_exclude_local_addresses_and_credentials() {
        for url in [
            "http://127.0.0.1/image.png",
            "http://169.254.169.254/image.png",
            "http://100.64.0.1/image.png",
            "http://[::ffff:10.0.0.3]/image.png",
            "http://[fc00::1]/image.png",
            "file:///tmp/image.png",
            "https://alice:secret@example.com/image.png",
        ] {
            assert!(!allowed_url(&Url::parse(url).unwrap()), "{url}");
        }
        assert!(allowed_url(
            &Url::parse("https://example.com/image.png").unwrap()
        ));
    }
}
