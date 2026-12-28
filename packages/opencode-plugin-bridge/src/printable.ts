const CONTROL =
    // Also those that turn the direction of text around.
    // eslint-disable-next-line no-control-regex
    /[\0-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;

/** Shows what could steer a terminal as `\u001b`. A repository can bring names with such characters. */
export const printable = (text: string): string =>
    text.replace(
        CONTROL,
        (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );

/** The same for a text of several lines, which stay lines. */
export const printableLines = (text: string): string =>
    text.split(/\r?\n/).map(printable).join('\n');
