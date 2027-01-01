import { createHash } from 'node:crypto';

/** Error codes shared by the X device routes and the session store. */
export class XCommandError extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
        this.name = 'XCommandError';
    }
}

export function sha256(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}
