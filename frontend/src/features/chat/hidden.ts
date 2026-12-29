// Messages removed from my own view only (the others still see them): kept on this PC, per account and conversation


// ---- messages removed from my own view only (the others still see them): kept on this PC, per account and conversation
// (another person signing in on this PC sees everything); the list from before it was per account is still read
const hiddenKey = (me: string, conv: string) => `m3d.hidden.${me}.${conv}`;

export const readHidden = (me: string, conv: string): number[] => {
    try {
        const v = JSON.parse(localStorage.getItem(hiddenKey(me, conv)) || localStorage.getItem(`m3d.hidden.${conv}`) || '[]');
        return Array.isArray(v) ? v.filter((x) => typeof x === 'number') : [];
    } catch { return []; }
};

export const saveHidden = (me: string, conv: string, seqs: number[]) => {
    try { localStorage.setItem(hiddenKey(me, conv), JSON.stringify(seqs.slice(-2000))); localStorage.removeItem(`m3d.hidden.${conv}`); } catch { /* not kept */ }
};
