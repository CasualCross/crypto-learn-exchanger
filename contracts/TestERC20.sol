// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title TestERC20 — simple mintable ERC20 token for local tests and Sepolia testnet deployment
contract TestERC20 is ERC20, Ownable {
    /// @notice Deploys the token and mints an initial supply to the deployer.
    /// @param name_ Token display name.
    /// @param symbol_ Token ticker symbol.
    /// @param initialSupply Initial token amount (in wei) minted to the deployer.
    constructor(string memory name_, string memory symbol_, uint256 initialSupply)
        ERC20(name_, symbol_)
        Ownable(msg.sender)
    {
        if (initialSupply > 0) {
            _mint(msg.sender, initialSupply);
        }
    }

    /// @notice Mints additional tokens to `to`. Restricted to the contract owner.
    /// @param to Recipient address.
    /// @param amount Amount in wei to mint.
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
