import { postJson } from '../../shared/lib/api';

/** The direct conversation with a person (made on first use): its id */
export async function directChat(personId: string) {
    const d = await postJson<{ id: string }>('/chat/api/direct', { with: personId });
    return d.id;
}
