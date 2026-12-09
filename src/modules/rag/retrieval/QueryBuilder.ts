/** 本轮输入始终完整保留，增强词与背景分别限制长度。 */
export function truncateRecallText(
    text: string,
    limit: number,
    fromEnd = false
): string {
    const chars = [...text];
    if (chars.length <= limit) {
        return text;
    }
    if (limit <= 0) {
        return '';
    }
    return fromEnd
        ? '...' + chars.slice(-limit).join('')
        : chars.slice(0, limit).join('') + '...';
}

export function buildRecallQuery(
    currentInput: string,
    unifiedQueries?: string[],
    background?: string,
    backgroundLimit = 600,
    includeLabels = true
): string {
    const enhanced = [
        ...new Set(
            (unifiedQueries || []).filter(
                (query) =>
                    typeof query === 'string' &&
                    query.trim() &&
                    query !== currentInput
            )
        )
    ].join('\n');
    const context = background?.trim() || '';
    if (!enhanced && !context) {
        return currentInput;
    }

    const parts = currentInput
        ? [(includeLabels ? '[Current]\n' : '') + currentInput]
        : [];
    if (enhanced) {
        parts.push(
            (includeLabels ? '[Query]\n' : '') +
                truncateRecallText(enhanced, 500)
        );
    }
    if (context && context !== currentInput) {
        parts.push(
            (includeLabels ? '[Context]\n' : '') +
                truncateRecallText(context, backgroundLimit, true)
        );
    }
    return parts.join('\n\n');
}
