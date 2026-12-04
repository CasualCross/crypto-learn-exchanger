// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface IMiniAMMReentryTarget {
    function swap(IERC20 tokenIn, uint256 amountIn, uint256 minAmountOut, address to) external returns (uint256);
}

/// @title ReentrantToken — ERC20 mock that invokes a callback into MiniAMM during transfers
/// @notice Used to verify reentrancy protection (Step 5) in tests.
contract ReentrantToken is ERC20 {
    address public targetPool;
    IERC20 public pairedToken;
    bool public attackOnTransfer;
    bool public reentrancyAttempted;
    bool public reentrancySucceeded;

    constructor(string memory name_, string memory symbol_, uint256 initialSupply) ERC20(name_, symbol_) {
        _mint(msg.sender, initialSupply);
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function configureAttack(address pool, IERC20 otherToken, bool enabled) external {
        targetPool = pool;
        pairedToken = otherToken;
        attackOnTransfer = enabled;
        reentrancyAttempted = false;
        reentrancySucceeded = false;
        otherToken.approve(pool, type(uint256).max);
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);

        // Simulate an ERC-777 tokensReceived hook when the pool transfers tokens out to a recipient
        if (attackOnTransfer && from == targetPool && to != address(0)) {
            attackOnTransfer = false; // avoid infinite recursion in case of success
            reentrancyAttempted = true;
            try IMiniAMMReentryTarget(targetPool).swap(pairedToken, 100, 0, to) {
                reentrancySucceeded = true;
            } catch {
                reentrancySucceeded = false;
            }
        }
    }
}
