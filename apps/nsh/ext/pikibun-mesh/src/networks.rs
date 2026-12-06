use netdev::prelude::{InterfaceType, get_interfaces};
use nsh_core::prelude::*;

/// One IPv4 network this device is on: one address of one of its interfaces that is up.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct MeshNetwork {
    /// The interface's system name, such as `en0`, `wlan0` or `pdp_ip0`.
    pub name: String,
    /// What the system says the interface is: "wifi", "ethernet", "cellular", "tunnel" or "other".
    pub kind: String,
    /// The address, such as `192.168.1.20`.
    pub address: String,
    /// The network's prefix length, such as 24.
    pub prefix: u32,
}

fn kind(value: InterfaceType) -> &'static str {
    match value {
        InterfaceType::Wireless80211 => "wifi",
        InterfaceType::Ethernet | InterfaceType::Ethernet3Megabit | InterfaceType::FastEthernetT | InterfaceType::FastEthernetFx | InterfaceType::GigabitEthernet => "ethernet",
        InterfaceType::Wwan | InterfaceType::Wwanpp | InterfaceType::Wwanpp2 | InterfaceType::Wman | InterfaceType::Ppp | InterfaceType::GenericModem => "cellular",
        InterfaceType::Tunnel => "tunnel",
        _ => "other",
    }
}

/// The IPv4 addresses of the interfaces that are up, but loopback ones, with their prefix.
pub(crate) fn list() -> Vec<MeshNetwork> {
    let mut found = Vec::new();
    for interface in get_interfaces() {
        if !interface.is_up() || interface.is_loopback() {
            continue;
        }
        for net in &interface.ipv4 {
            if net.addr().is_loopback() || net.addr().is_unspecified() {
                continue;
            }
            found.push(MeshNetwork { name: interface.name.clone(), kind: kind(interface.if_type).to_owned(), address: net.addr().to_string(), prefix: u32::from(net.prefix_len()) });
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_ipv4_networks_but_loopback() {
        for network in list() {
            let address: std::net::Ipv4Addr = network.address.parse().expect("an IPv4 address");
            assert!(!address.is_loopback() && !address.is_unspecified(), "{network:?}");
            assert!(network.prefix <= 32, "{network:?}");
            assert!(["wifi", "ethernet", "cellular", "tunnel", "other"].contains(&network.kind.as_str()), "{network:?}");
            assert!(!network.name.is_empty());
        }
    }
}
