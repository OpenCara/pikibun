export interface TrustedHost {
  connectorId: string;
  trustedAt: string;
}

export interface TrustedHostsResponse {
  hosts: TrustedHost[];
  browserOnly?: { connectorId: string }[];
}
