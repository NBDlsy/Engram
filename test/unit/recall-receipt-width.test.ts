import { describe, expect, it } from 'vitest';
import { DEFAULT_RECALL_CONFIG } from '@/config/types/defaults';
import { normalizeRecallReceiptWidth } from '@/config/types/rag';

describe('召回面板宽度配置', () => {
    it('旧配置、无效值及缺失值沿用 520px', () => {
        expect(DEFAULT_RECALL_CONFIG.recallReceiptWidth).toBe(520);
        for (const value of [undefined, null, '', '700', NaN, Infinity, 0, -1]) {
            expect(normalizeRecallReceiptWidth(value)).toBe(520);
        }
    });

    it('保存有效像素值并约束到支持的范围', () => {
        expect(normalizeRecallReceiptWidth(700)).toBe(700);
        expect(normalizeRecallReceiptWidth(700.6)).toBe(701);
        expect(normalizeRecallReceiptWidth(1)).toBe(200);
        expect(normalizeRecallReceiptWidth(5000)).toBe(2400);
    });
});
