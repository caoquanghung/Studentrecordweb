'use client';

import type { Combination, StudyStatus } from '@/types/study';

type ReadinessPolicy = StudyStatus['policy'];

function requiredMegabitsPerSecond(combination: Combination, margin: number, minimum: number) {
  const measured = combination.videos
    .filter((video) => video.sizeBytes && video.durationSeconds > 0)
    .map((video) => (Number(video.sizeBytes) * 8) / video.durationSeconds / 1_000_000);
  const baseline = measured.length ? Math.max(...measured) * margin : minimum;
  return Math.max(0.25, Number.isFinite(baseline) ? baseline : 2);
}

/**
 * Confirms that every later video in the playlist answers a 1-byte range request, so a
 * missing or forbidden file is caught before Start rather than mid-attempt (spec §7.2).
 */
async function checkRemainingVideosReachable(combination: Combination, timeoutMs: number) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const results = await Promise.all(combination.videos.slice(1).map(async (video) => {
      try {
        const response = await fetch(video.storageUrl, {
          cache: 'no-store',
          headers: { Range: 'bytes=0-0' },
          signal: controller.signal,
        });
        await response.body?.cancel().catch(() => undefined);
        return response.ok ? null : video;
      } catch {
        return video;
      }
    }));
    const unreachable = results.find((video) => video !== null);
    if (unreachable) {
      throw new Error(`Không truy cập được video "${unreachable.title}" trên cloud. Hãy thử lại sau hoặc liên hệ nhóm nghiên cứu.`);
    }
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function checkStreamingReadiness(combination: Combination, policy?: ReadinessPolicy) {
  if (!navigator.onLine) throw new Error('Thiết bị đang offline. Study luôn cần Internet để xác thực và gửi telemetry.');
  const probe = document.createElement('video');
  // `mimeType` may carry a codecs parameter (video/mp4; codecs="avc1.640028, mp4a.40.2");
  // canPlayType then answers for the exact codecs instead of only the container.
  const unsupported = combination.videos.find((video) => !probe.canPlayType(video.mimeType));
  if (unsupported) throw new Error(`Trình duyệt không hỗ trợ định dạng ${unsupported.mimeType}.`);
  const target = combination.videos[0];
  if (!target) throw new Error('Combination không có video để kiểm tra.');
  const sampleBytes = policy?.readinessSampleBytes ?? 1_048_576;
  const timeoutMs = (policy?.readinessTimeoutSeconds ?? 15) * 1000;
  const bitrateMargin = policy?.streamBitrateMargin ?? 1.5;
  const minimumStreamMbps = policy?.minimumStreamMbps ?? 2;

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = performance.now();
  let receivedBytes = 0;
  try {
    const response = await fetch(target.storageUrl, {
      cache: 'no-store',
      headers: { Range: `bytes=0-${sampleBytes - 1}` },
      signal: controller.signal,
    });
    if (!response.ok || !response.body) throw new Error('Không thể tải mẫu video từ cloud storage.');
    const reader = response.body.getReader();
    while (receivedBytes < sampleBytes) {
      const chunk = await reader.read();
      if (chunk.done) break;
      receivedBytes += chunk.value.byteLength;
    }
    await reader.cancel().catch(() => undefined);
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      throw new Error('Kiểm tra streaming quá thời gian; hãy thử lại hoặc chọn tải video về trình duyệt.');
    }
    throw cause;
  } finally {
    window.clearTimeout(timeout);
  }
  const durationMs = Math.max(1, performance.now() - startedAt);
  await checkRemainingVideosReachable(combination, timeoutMs);
  const downloadMbps = (receivedBytes * 8) / durationMs / 1000;
  const requiredMbps = requiredMegabitsPerSecond(combination, bitrateMargin, minimumStreamMbps);
  if (receivedBytes < 65_536 || downloadMbps < requiredMbps) {
    throw new Error(`Tốc độ đo được ${downloadMbps.toFixed(1)} Mbps, thấp hơn mức ${requiredMbps.toFixed(1)} Mbps. Hãy chọn tải video về trình duyệt hoặc thử lại sau.`);
  }
  return {
    downloadMbps: Number(downloadMbps.toFixed(2)),
    requiredMbps: Number(requiredMbps.toFixed(2)),
    sampleBytes: receivedBytes,
    durationMs: Math.round(durationMs),
    testedVideoId: target.id,
    reachableVideoCount: combination.videos.length,
  };
}
