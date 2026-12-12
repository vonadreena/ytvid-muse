export function driveAccountBlocksCredentialDeletion(status: string): boolean {
    return status !== "DISCONNECTED";
}

export function shouldDetachDriveAccountCredential(status: string): boolean {
    return status === "DISCONNECTED";
}
