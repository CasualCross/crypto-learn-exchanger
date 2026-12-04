// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

contract MiniAMM is ERC20, ReentrancyGuard
{
    using SafeERC20 for IERC20;

    uint256 public constant MINIMUM_LIQUIDITY = 1000;
    address public constant DEAD = address(0xdEaD); // locked shares 1000 vault
    uint256 public constant FEE_NUMERATOR = 997; // 0.3% fee
    uint256 public constant FEE_DENOMINATOR = 1000;

    IERC20 public immutable tokenA;
    IERC20 public immutable tokenB;
    uint256 public reserveA;
    uint256 public reserveB;

    event LiquidityAdded(address indexed provider, uint256 amountA, uint256 amountB, uint256 shares);
    event LiquidityRemoved(address indexed provider, uint256 amountA, uint256 amountB, uint256 shares);
    event Swap(address indexed sender, address indexed tokenIn, uint256 amountIn, uint256 amountOut, address indexed to);

    constructor(IERC20 a, IERC20 b) ERC20("MiniAMM LP", "MLP")
    {
        require(address(a) != address(0) && address(b) != address(0), "zero token");
        require(address(a) != address(b), "identical tokens");
        tokenA = a;
        tokenB = b;
    }

    event Sync(uint256 reserveA, uint256 reserveB);

    event Skim(address indexed to, uint256 amountA, uint256 amountB);

    function quote(uint256 amountIn, uint256 reserveIn, uint256 reserveOut) public pure returns (uint256)
    {
        require(amountIn > 0, "zero amount");
        require(reserveIn > 0 && reserveOut > 0, "zero reserve");
        return (amountIn * reserveOut) / reserveIn;
    }

    function getAmountOut(uint256 amountIn, uint256 reserveIn, uint256 reserveOut) public pure returns (uint256)
    {
        require(amountIn > 0, "zero amount");
        require(reserveIn > 0 && reserveOut > 0, "zero reserve");
        uint256 inWithFee = amountIn * FEE_NUMERATOR;
        uint256 numerator = inWithFee * reserveOut;
        uint256 denominator = (reserveIn * FEE_DENOMINATOR) + inWithFee;
        return numerator / denominator;
    }

    function addLiquidity(uint256 amountADesired, uint256 amountBDesired, uint256 minShares)
        external
        nonReentrant
        returns (uint256 usedA, uint256 usedB, uint256 shares)
    {
        require(amountADesired > 0 && amountBDesired > 0, "zero amount");

        uint256 supply = totalSupply();
        if (supply == 0)
        {
            usedA = amountADesired;
            usedB = amountBDesired;
            uint256 liquidity = Math.sqrt(usedA * usedB);
            require(liquidity > MINIMUM_LIQUIDITY, "insufficient initial liquidity");
            shares = liquidity - MINIMUM_LIQUIDITY;
        }
        else
        {
            uint256 optimalB = quote(amountADesired, reserveA, reserveB);
            if (optimalB <= amountBDesired)
            {
                usedA = amountADesired;
                usedB = optimalB;
            }
            else
            {
                uint256 optimalA = quote(amountBDesired, reserveB, reserveA);
                require(optimalA <= amountADesired, "excessive amountA");
                usedA = optimalA;
                usedB = amountBDesired;
            }
            require(usedA > 0 && usedB > 0, "zero used amount");
            shares = Math.min((usedA * supply) / reserveA, (usedB * supply) / reserveB);
        }

        require(shares > 0 && shares >= minShares, "insufficient shares");

        tokenA.safeTransferFrom(msg.sender, address(this), usedA);
        tokenB.safeTransferFrom(msg.sender, address(this), usedB);

        if (supply == 0)
        {
            _mint(DEAD, MINIMUM_LIQUIDITY);
        }
        _mint(msg.sender, shares);

        reserveA += usedA;
        reserveB += usedB;

        emit LiquidityAdded(msg.sender, usedA, usedB, shares);
    }

    function removeLiquidity(uint256 shares, uint256 minAmountA, uint256 minAmountB)
        external
        nonReentrant
        returns (uint256 amountA, uint256 amountB)
    {
        require(shares > 0, "zero shares");

        uint256 supply = totalSupply();
        amountA = (shares * reserveA) / supply;
        amountB = (shares * reserveB) / supply;

        require(amountA > 0 && amountB > 0, "insufficient liquidity burned");
        require(amountA >= minAmountA && amountB >= minAmountB, "slippage");

        _burn(msg.sender, shares);
        reserveA -= amountA;
        reserveB -= amountB;

        emit LiquidityRemoved(msg.sender, amountA, amountB, shares);

        tokenA.safeTransfer(msg.sender, amountA);
        tokenB.safeTransfer(msg.sender, amountB);
    }

    function swap(IERC20 tokenIn, uint256 amountIn, uint256 minAmountOut, address to)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        bool isA = address(tokenIn) == address(tokenA);
        require(isA || address(tokenIn) == address(tokenB), "invalid token");
        require(to != address(0), "zero recipient");
        require(amountIn > 0, "zero amount");
        require(reserveA > 0 && reserveB > 0, "empty pool");

        (uint256 resIn, uint256 resOut, IERC20 tokenOut) = isA
            ? (reserveA, reserveB, tokenB)
            : (reserveB, reserveA, tokenA);

        amountOut = getAmountOut(amountIn, resIn, resOut);
        require(amountOut > 0 && amountOut >= minAmountOut, "insufficient output");

        tokenIn.safeTransferFrom(msg.sender, address(this), amountIn);

        if (isA)
        {
            reserveA += amountIn;
            reserveB -= amountOut;
        }
        else
        {
            reserveB += amountIn;
            reserveA -= amountOut;
        }

        emit Swap(msg.sender, address(tokenIn), amountIn, amountOut, to);

        tokenOut.safeTransfer(to, amountOut);
    }

    function getAmountIn(uint256 amountOut, uint256 reserveIn, uint256 reserveOut) public pure returns (uint256)
    {
        require(amountOut > 0, "zero amount");
        require(reserveIn > 0 && reserveOut > 0, "zero reserve");
        require(amountOut < reserveOut, "insufficient liquidity");

        uint256 numerator = reserveIn * amountOut * FEE_DENOMINATOR;
        uint256 denominator = (reserveOut - amountOut) * FEE_NUMERATOR;
        return (numerator / denominator) + 1;
    }

    function sync() external nonReentrant
    {
        reserveA = tokenA.balanceOf(address(this));
        reserveB = tokenB.balanceOf(address(this));
        emit Sync(reserveA, reserveB);
    }

    function skim(address to) external nonReentrant
    {
        require(to != address(0), "zero recipient");

        uint256 balA = tokenA.balanceOf(address(this));
        uint256 balB = tokenB.balanceOf(address(this));

        uint256 excessA = balA > reserveA ? balA - reserveA : 0;
        uint256 excessB = balB > reserveB ? balB - reserveB : 0;

        if (excessA > 0)
        {
            tokenA.safeTransfer(to, excessA);
        }
        if (excessB > 0)
        {
            tokenB.safeTransfer(to, excessB);
        }

        emit Skim(to, excessA, excessB);
    }
}
