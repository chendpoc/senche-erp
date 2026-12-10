interface CloudConfig {
    functionName: string;
    envId: string;
    sourceSha?: string;
}
interface Diagnostic {
    kind: string;
}
interface CloudOptions {
    config: CloudConfig;
    initialize(): {
        state: string;
        message: string;
    };
    session(): {
        access_token: string;
    } | null | undefined;
    describeFailure(action: string, error: unknown, origin: string): Diagnostic;
    retainFirstCloudFailure(diagnostic: Diagnostic): void;
}
export declare function createCloudRequest({ config, initialize, session, describeFailure, retainFirstCloudFailure, }: CloudOptions, parse: typeof import('../request/index').parseApiResponse): <T>(action: string, args: unknown[], beforeSend?: () => void) => Promise<T>;
export {};
