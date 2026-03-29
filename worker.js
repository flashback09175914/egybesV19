export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const apiUrl = url.searchParams.get('apiurl');

    if (!apiUrl) {
      return new Response("Paramètre 'apiurl' manquant\n", { headers: { 'Content-Type': 'text/plain' } });
    }

    // Generate random userId
    const userId = 'anon_' + randStr(10) + '_' + randStr(8);

    const headers = {
      'Origin': 'https://cartoony.net',
      'Referer': apiUrl,
      'sec-fetch-dest': 'empty',
      'sec-fetch-mode': 'cors',
      'sec-fetch-site': 'same-origin',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
      'x-cartoony-client': 'web-frontend-v1'
    };

    let fetchUrl, fetchOptions;

    if (apiUrl.includes('/sp/')) {
      // POST request for /sp/ URLs
      const match = apiUrl.match(/(\d+)\/?$/);
      if (!match) {
        return new Response("Impossible d'extraire l'ID de l'épisode\n", { headers: { 'Content-Type': 'text/plain' } });
      }
      const episodeId = parseInt(match[1]);
      fetchUrl = 'https://cartoony.net/api/sp/episode/link';
      fetchOptions = {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ episodeId, userId })
      };
    } else {
      // GET request for /watch/ URLs
      const match = apiUrl.match(/\/watch\/(\d+)\/(\d+)/);
      if (!match) {
        return new Response("Impossible d'extraire showId et episodeId\n", { headers: { 'Content-Type': 'text/plain' } });
      }
      const showId = match[1];
      const episodeId = match[2];
      fetchUrl = `https://cartoony.net/api/episode?episodeId=${episodeId}&showId=${showId}`;
      fetchOptions = { method: 'GET', headers };
    }

    // Call the API
    let response;
    try {
      response = await fetch(fetchUrl, fetchOptions);
    } catch (e) {
      return new Response(`Erreur réseau: ${e.message}\n`, { headers: { 'Content-Type': 'text/plain' } });
    }

    if (response.status !== 200) {
      const text = await response.text();
      return new Response(`Erreur API (${response.status}): ${text}\n`, { headers: { 'Content-Type': 'text/plain' } });
    }

    let json;
    try {
      json = await response.json();
    } catch (e) {
      return new Response(`Erreur de parsing JSON: ${e.message}\n`, { headers: { 'Content-Type': 'text/plain' } });
    }

    let output = '';

    // Decrypt if iv + encryptedData present
    if (json.iv && json.encryptedData) {
      const keyStr = "7annaba3l_loves_crypto_safe_key!";
      const iv = hexToBytes(json.iv);
      const encrypted = hexToBytes(json.encryptedData);

      let decrypted;
      try {
        decrypted = await aesDecrypt(keyStr, iv, encrypted);
      } catch (e) {
        return new Response(`Erreur de décryptage: ${e.message}\n`, { headers: { 'Content-Type': 'text/plain' } });
      }

      let data;
      try {
        data = JSON.parse(decrypted);
      } catch (e) {
        return new Response(`Erreur de parsing du JSON décrypté: ${e.message}\n`, { headers: { 'Content-Type': 'text/plain' } });
      }

      if (data.link) {
        const link = data.link;
        output += `file:"${link}",label:"auto"\n`;

        // Fetch and parse M3U8
        let m3u8Text;
        try {
          const m3u8Resp = await fetch(link, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
            },
            redirect: 'follow'
          });
          m3u8Text = await m3u8Resp.text();
        } catch (e) {
          return new Response(output + `Erreur fetch M3U8: ${e.message}\n`, { headers: { 'Content-Type': 'text/plain' } });
        }

        if (m3u8Text) {
          const base = link.replace(/\/[^/]+\.m3u8.*$/, '/');
          const streamRegex = /RESOLUTION=(\d+)x(\d+).*?\n([^\n]+\.m3u8[^\s]*)/gi;
          const allowed = [1080, 720, 480, 360, 240];
          const available = {};

          let m;
          while ((m = streamRegex.exec(m3u8Text)) !== null) {
            const height = parseInt(m[2]);
            let file = m[3].trim();
            if (!file.startsWith('http')) {
              file = base + file.replace(/^\//, '');
            }
            available[height] = file;
          }

          for (const h of allowed) {
            let closestHeight = null;
            let minDiff = Infinity;
            for (const ah of Object.keys(available)) {
              const diff = Math.abs(h - parseInt(ah));
              if (diff < minDiff) {
                minDiff = diff;
                closestHeight = parseInt(ah);
              }
            }
            if (closestHeight !== null) {
              output += `file:"${available[closestHeight]}",label:"${h}p"\n`;
            }
          }
        }

      } else if (data.streamUrl) {
        const streamUrl = data.streamUrl.replace('.json', '.js');
        output += `file:"${streamUrl}",label:"auto"\n`;
      } else {
        output += "Aucun lien trouvé dans le JSON décrypté\n";
        output += JSON.stringify(data, null, 2) + "\n";
      }

    } else {
      // Unencrypted JSON
      if (json.streamUrl) {
        const streamUrl = json.streamUrl.replace('.json', '.js');
        output += `file:"${streamUrl}",label:"auto"\n`;
      } else {
        output += "Aucun lien trouvé\n";
        output += JSON.stringify(json, null, 2) + "\n";
      }
    }

    return new Response(output, { headers: { 'Content-Type': 'text/plain' } });
  }
};

// ─── Helpers ───────────────────────────────────────────────────────────────

function randStr(n) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  const arr = new Uint32Array(n);
  crypto.getRandomValues(arr);
  for (let i = 0; i < n; i++) {
    s += chars[arr[i] % chars.length];
  }
  return s;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

async function aesDecrypt(keyStr, iv, encrypted) {
  const enc = new TextEncoder();
  const keyBytes = enc.encode(keyStr); // 32 bytes for AES-256

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'AES-CBC' },
    false,
    ['decrypt']
  );

  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-CBC', iv },
    cryptoKey,
    encrypted
  );

  return new TextDecoder().decode(decrypted);
}
