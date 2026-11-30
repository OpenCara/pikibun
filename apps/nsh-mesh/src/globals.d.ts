interface CryptoKey {
  readonly algorithm: any;
  readonly extractable: boolean;
  readonly type: any;
  readonly usages: any[];
}

interface CryptoKeyPair {
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
}
