export type WorkerDriveRefreshCredentials = {
    access_token?: string | null;
    refresh_token?: string | null;
    expiry_date?: number | null;
};

/**
 * Keep every credential returned by google-auth-library when adapting it to
 * the worker's Drive token manager. Google may rotate the refresh token.
 */
export function mapWorkerDriveRefreshCredentials(
    credentials: WorkerDriveRefreshCredentials,
): { access_token?: string; refresh_token?: string; expiry_date?: number } {
    return {
        ...(credentials.access_token ? { access_token: credentials.access_token } : {}),
        ...(credentials.refresh_token ? { refresh_token: credentials.refresh_token } : {}),
        ...(credentials.expiry_date ? { expiry_date: credentials.expiry_date } : {}),
    };
}
