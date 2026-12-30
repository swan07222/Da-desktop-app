import { useEffect, useState } from 'react';

/** A file still on this PC, as an address the window can show or play */
export function useFileUrl(file: File) {
    const [url, setUrl] = useState('');
    useEffect(() => {
        const u = URL.createObjectURL(file);
        setUrl(u);
        return () => URL.revokeObjectURL(u);
    }, [file]);
    return url;
}
