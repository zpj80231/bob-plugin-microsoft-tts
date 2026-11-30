/**
 * @module core/audio-cache
 * @description 通用 TTS 音频内存缓存。
 *
 * 缓存完全位于内存中，不写入磁盘。相同请求在 TTL 内直接复用音频，
 * 并发相同请求共享同一个 Promise；失败结果不会进入缓存。
 * 当缓存总字节数超过上限时，按最近最少使用顺序淘汰。
 */

/** 缓存条目 */
interface AudioCacheEntry {
    /** 请求身份 */
    key: string;
    /** 音频字节 */
    bytes: number[];
    /** 最近一次写入或命中后的过期时间戳 */
    expiresAt: number;
}

/**
 * 带 TTL 和 LRU 淘汰的音频缓存
 */
export class AudioCache {
    private readonly entries = new Map<string, AudioCacheEntry>();
    private readonly pending = new Map<string, Promise<number[]>>();
    private totalBytes = 0;
    private expiryTimer: ReturnType<typeof setTimeout> | undefined;

    /**
     * @param ttlMs - 条目在最近一次写入或命中后的保留时长（毫秒）
     * @param maxTotalBytes - 所有缓存条目允许占用的最大字节数
     * @param maxEntryBytes - 单条音频允许进入缓存的最大字节数
     * @param maxEntries - 最多保留的缓存条目数
     */
    constructor(
        private readonly ttlMs: number,
        private readonly maxTotalBytes: number,
        private readonly maxEntryBytes: number,
        private readonly maxEntries: number,
    ) {}

    /**
     * 读取缓存，未命中时执行合成并缓存成功结果
     *
     * @param key - 请求身份
     * @param synthesize - 缓存未命中时执行的合成函数
     * @returns 音频字节
     */
    run(key: string, synthesize: () => Promise<number[]>): Promise<number[]> {
        const cached = this.read(key);
        if (cached) return Promise.resolve(cached);

        const inflight = this.pending.get(key);
        if (inflight) return inflight;

        const operation = Promise.resolve()
            .then(synthesize)
            .then((bytes) => {
                this.retain(key, bytes);
                return bytes;
            })
            .finally(() => {
                this.pending.delete(key);
            });
        this.pending.set(key, operation);
        return operation;
    }

    /**
     * 读取并续期缓存
     *
     * @param key - 请求身份
     * @returns 命中的音频字节，未命中时为 `undefined`
     */
    private read(key: string): number[] | undefined {
        const entry = this.entries.get(key);
        if (!entry) return undefined;
        if (Date.now() >= entry.expiresAt) {
            this.remove(key);
            this.scheduleExpiry();
            return undefined;
        }

        // 命中后刷新 TTL，并移到 Map 尾部表示最近使用。
        this.entries.delete(key);
        entry.expiresAt = Date.now() + this.ttlMs;
        this.entries.set(key, entry);
        this.scheduleExpiry();
        return entry.bytes;
    }

    /**
     * 缓存成功音频
     *
     * @param key - 请求身份
     * @param bytes - 音频字节
     */
    private retain(key: string, bytes: number[]): void {
        if (bytes.length === 0
            || bytes.length > this.maxEntryBytes
            || bytes.length > this.maxTotalBytes
            || this.maxEntries < 1) {
            return;
        }

        this.remove(key);
        while ((this.totalBytes + bytes.length > this.maxTotalBytes
            || this.entries.size >= this.maxEntries)
            && this.entries.size > 0) {
            const oldestKey = this.entries.keys().next().value;
            if (oldestKey == null) break;
            this.remove(oldestKey);
        }

        this.entries.set(key, {
            key,
            bytes,
            expiresAt: Date.now() + this.ttlMs,
        });
        this.totalBytes += bytes.length;
        this.scheduleExpiry();
    }

    /**
     * 删除指定缓存条目
     *
     * @param key - 请求身份
     */
    private remove(key: string): void {
        const entry = this.entries.get(key);
        if (!entry) return;
        this.entries.delete(key);
        this.totalBytes -= entry.bytes.length;
    }

    /**
     * 清理所有已过期条目并重新安排下一次过期检查
     */
    private scheduleExpiry(): void {
        if (this.expiryTimer != null) {
            clearTimeout(this.expiryTimer);
            this.expiryTimer = undefined;
        }
        if (this.entries.size === 0) return;

        const now = Date.now();
        const expired: string[] = [];
        let nextExpiry = Infinity;
        this.entries.forEach((entry, key) => {
            if (now >= entry.expiresAt) {
                expired.push(key);
            } else if (entry.expiresAt < nextExpiry) {
                nextExpiry = entry.expiresAt;
            }
        });
        for (let i = 0; i < expired.length; i++) {
            this.remove(expired[i]);
        }
        if (nextExpiry === Infinity) return;

        this.expiryTimer = setTimeout(() => {
            this.expiryTimer = undefined;
            this.scheduleExpiry();
        }, Math.max(0, nextExpiry - Date.now()));
    }
}
