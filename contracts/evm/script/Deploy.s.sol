// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";

/// Deploy with a dedicated deployer key from the environment:
///   DEPLOYER_PRIVATE_KEY=... forge script script/Deploy.s.sol \
///     --rpc-url $EVM_RPC_URL --broadcast --verify
contract Deploy is Script {
    function run() external returns (EvidenceRegistry registry) {
        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(deployerKey);
        registry = new EvidenceRegistry();
        vm.stopBroadcast();
        console.log("EvidenceRegistry deployed at", address(registry));
    }
}
