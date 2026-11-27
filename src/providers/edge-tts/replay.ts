/**
 * @file Edge TTS 短时内存重放
 * @description 只保留最近一次成功合成的音频，并在短时间内复用相同请求。
 *   缓存完全位于内存中，不会写入磁盘，也不保留历史记录。
 */

/** 缓存中的音频条目 */
interface ReplayEntry {
    /** 请求身份 */
    key: string;
    /** 合成音频字节 */
    bytes: number[];
    /** 发起合成时的单调序号，用于阻止旧请求覆盖新缓存 */
    sequence: number;
    /** 缓存过期时间戳 */
    expiresAt: number;
}

/**
 * Edge TTS 成功音频的短时重放缓存
 */
export class EdgeReplayCache {
    private entry: ReplayEntry | undefined;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private pending = new Map<string, Promise<number[]>>();
    private sequence = 0;

    /**
     * @param ttlMs - 音频在最后一次写入或命中后的保留时长（毫秒）
     * @param maxBytes - 允许缓存的最大音频字节数
     */
    constructor(
        private readonly ttlMs: number,
        private readonly maxBytes: number,
    ) {}

    /**
     * 获取缓存音频，或执行一次新的合成
     *
     * @param key - 请求身份
     * @param synthesize - 缓存未命中时执行的合成函数
     * @returns 合成音频字节
     */
    run(key: string, synthesize: () => Promise<number[]>): Promise<number[]> {
        const cached = this.read(key);
        if (cached) return Promise.resolve(cached);

        const inflight = this.pending.get(key);
        if (inflight) return inflight;

        const sequence = ++this.sequence;
        const operation = Promise.resolve()
            .then(synthesize)
            .then((bytes) => {
                this.retain(key, bytes, sequence);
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
        const entry = this.entry;
        if (!entry || entry.key !== key) return undefined;
        if (Date.now() >= entry.expiresAt) {
            this.entry = undefined;
            if (this.timer != null) {
                clearTimeout(this.timer);
                this.timer = undefined;
            }
            return undefined;
        }
        this.scheduleExpiry(entry);
        return entry.bytes;
    }

    /**
     * 保存新的成功音频
     *
     * @param key - 请求身份
     * @param bytes - 合成音频字节
     * @param sequence - 发起合成时的单调序号
     */
    private retain(key: string, bytes: number[], sequence: number): void {
        if (bytes.length === 0 || bytes.length > this.maxBytes) return;
        if (this.entry && this.entry.sequence > sequence) return;

        const entry: ReplayEntry = {key, bytes, sequence, expiresAt: 0};
        this.entry = entry;
        this.scheduleExpiry(entry);
    }

    /**
     * 重新安排缓存过期时间
     *
     * @param entry - 当前缓存条目
     */
    private scheduleExpiry(entry: ReplayEntry): void {
        if (this.timer != null) {
            clearTimeout(this.timer);
        }
        entry.expiresAt = Date.now() + this.ttlMs;
        this.timer = setTimeout(() => {
            if (this.entry === entry) {
                this.timer = undefined;
                this.entry = undefined;
            }
        }, this.ttlMs);
    }
}
