// Which network the app runs against, and what is deployed there.
//
// LocalNet: the API's dev wallets stand in for the Loop wallet.
// DevNet: the Loop wallet (Loop SDK).

import release from '../../daml/release.json'

export type NetworkName = 'localnet' | 'devnet'

export const NETWORK: NetworkName = import.meta.env.VITE_NETWORK === 'devnet' ? 'devnet' : 'localnet'

export interface Deployment {
  packageName: string
  packageId: string
  synchronizerId: string
  /** Missing until a registry runs this package on the network. */
  registry?: {
    admin: string
    registryCid: string
    /** The directory changes with every new collection; this is the first one. */
    directoryCid: string
    validator: string
  }
}

export const DEVNET: Deployment = {
  packageName: release.name,
  packageId: release.packageId,
  synchronizerId: 'global-domain::1220be58c29e65de40bf273be1dc2b266d43a9a002ea5b18955aeef7aac881bb471a',
}

export const NETWORK_LABEL: Record<NetworkName, string> = { localnet: 'LocalNet', devnet: 'DevNet' }
