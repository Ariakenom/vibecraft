# What each era takes

Generated from `src/defs.rs` and the map generators: don't edit it. After
changing a cost, a producer, a house or a map, run

    VC_WRITE=1 cargo test --release steps_report

and `git diff docs/design/steps.md` shows what the change does to each step.
(A plain `cargo test` fails while this file is out of date.)

One player from an empty start, nothing torn down on the way, every deposit
found, no soldiers: the fewest new buildings for each step
(`econ::road_map`; the game's Eras screen shows the same from the player's
own town). Each step is 10 houses filled with every good they can use, then
upgraded.

| To reach | Houses | New buildings | Buildings in all | Workers needed | People | At work |
|---|---|--:|--:|--:|--:|--:|
| Medieval | 10 Cottage | 22 | 22 | 23 | 64 | 35% |
| Gunpowder | 10 Townhouse | 22 | 44 | 57 | 104 | 54% |
| Industrial | 10 Tenement | 11 | 55 | 75 | 144 | 52% |
| Modern | 10 Apartment | 5 | 60 | 91 | 184 | 49% |
| Atomic | 10 TowerBlock | 4 | 64 | 107 | 224 | 47% |

## Medieval: 10 Cottage

- Each house holds 2 wood, 1 stone; of the Ancient era's own: 2 wood, 1 stone.
- 10 of each good: grain, fish, meat.
- Workers: 23 needed, 64 people, 41 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| FishingBoat | 0 | 4 | 1 | 1 wood | nothing | 3 fish |
| Farm | 0 | 5 | 1 | 1 wood | nothing | 2 grain |
| LumberCamp | 0 | 5 | 1 | nothing | nothing | 8 wood |
| Quarry | 0 | 2 | 2 | 2 wood | nothing | 6 stone |
| Dock | 0 | 1 | 0 | 2 wood | nothing | nothing |
| HuntingLodge | 0 | 5 | 1 | 1 wood | nothing | 2 meat |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 42 | 40 | 2 |
| Stone | 13 | 10 | 3 |
| Grain | 11 | 10 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 1 | 0 | 1 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Forest | 5 | 11–12 tiles | 11–11 tiles | 11–11 tiles | 11–14 tiles |
| Stone | 2 | 10–13 tiles | 23–33 tiles | 22–37 tiles | 25–37 tiles |
| Game | 5 | 9–11 tiles | 25–30 tiles | 25–30 tiles | 23–33 tiles |
| Fish | 4 | 19–20 tiles | 25–25 tiles | 8–29 tiles | 12–31 tiles |

## Gunpowder: 10 Townhouse

- Each house holds 2 wood, 2 stone, 2 brick, 1 iron; of the Medieval era's own: 2 brick, 1 iron.
- 10 of each good: grain, fish, meat, fruit, clothes.
- Workers: 57 needed, 104 people, 47 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| Quarry | 2 | 4 | 2 | 2 wood | nothing | 6 stone |
| Orchard | 0 | 5 | 1 | 1 wood | nothing | 2 fruit |
| SheepFarm | 0 | 2 | 1 | 1 wood | nothing | 4 wool |
| IronMine | 0 | 2 | 2 | 2 wood | nothing | 8 iron |
| Brickworks | 0 | 4 | 2 | 2 stone | nothing | 6 brick |
| Weaver | 0 | 3 | 1 | 2 wood | 2 wool | 4 clothes |
| Sawmill | 0 | 2 | 2 | 2 stone, 1 brick | nothing | 16 wood |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 74 | 65 | 9 |
| Stone | 37 | 32 | 5 |
| Grain | 11 | 10 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 11 | 10 | 1 |
| Wool | 8 | 6 | 2 |
| Iron | 16 | 10 | 6 |
| Brick | 24 | 22 | 2 |
| Clothes | 12 | 10 | 2 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Fertile | 5 | 8–12 tiles | 25–33 tiles | 23–33 tiles | 25–37 tiles |
| Forest | 2 | 11–12 tiles | 11–11 tiles | 11–11 tiles | 11–14 tiles |
| Stone | 4 | 10–13 tiles | 23–33 tiles | 22–37 tiles | 25–37 tiles |
| Iron | 2 | 16–21 tiles | 33–60 tiles | 24–45 tiles | 30–52 tiles |
| Clay | 4 | 11–25 tiles | 38–59 tiles | 23–38 tiles | 28–59 tiles |
| Hills | 2 | 17–24 tiles | 33–57 tiles | 22–50 tiles | 34–63 tiles |

## Industrial: 10 Tenement

- Each house holds 2 wood, 2 stone, 4 brick, 2 gunpowder; of the Gunpowder era's own: 2 gunpowder.
- 10 of each good: grain, fish, meat, fruit, clothes, furniture, books.
- Workers: 75 needed, 144 people, 69 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| SaltpeterWorks | 0 | 1 | 2 | 1 wood, 1 brick | nothing | 10 nitrate |
| PowderMill | 0 | 2 | 2 | 2 wood, 1 brick | 2 nitrate, 1 wood | 10 gunpowder |
| Carpenter | 0 | 2 | 1 | 1 wood, 1 brick | 2 wood | 6 furniture |
| Printer | 0 | 2 | 1 | 1 stone, 2 brick | 2 wood | 6 books |
| Sawmill | 2 | 1 | 2 | 2 stone, 1 brick | nothing | 16 wood |
| Stoneworks | 0 | 1 | 2 | 3 wood | nothing | 14 stone |
| Kiln | 0 | 2 | 2 | 4 stone | nothing | 20 brick |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 90 | 85 | 5 |
| Stone | 51 | 44 | 7 |
| Grain | 11 | 10 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 11 | 10 | 1 |
| Wool | 8 | 6 | 2 |
| Iron | 16 | 0 | 16 |
| Brick | 64 | 52 | 12 |
| Clothes | 12 | 10 | 2 |
| Nitrate | 10 | 4 | 6 |
| Gunpowder | 20 | 20 | 0 |
| Furniture | 12 | 10 | 2 |
| Books | 12 | 10 | 2 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Forest | 1 | 11–12 tiles | 11–11 tiles | 11–11 tiles | 11–14 tiles |
| Stone | 1 | 10–13 tiles | 23–33 tiles | 22–37 tiles | 25–37 tiles |
| Clay | 2 | 11–25 tiles | 38–59 tiles | 23–38 tiles | 28–59 tiles |
| Nitrate | 1 | 12–13 tiles | 55–77 tiles | 23–50 tiles | 36–65 tiles |

## Modern: 10 Apartment

- Each house holds 1 wood, 2 stone, 3 brick, 4 steel; of the Industrial era's own: 4 steel.
- 10 of each good: grain, fish, meat, fruit, clothes, furniture, books, heating, newspapers.
- Workers: 91 needed, 184 people, 93 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| CoalMine | 0 | 1 | 3 | 2 wood, 1 brick | nothing | 16 coal |
| SteelMill | 0 | 2 | 4 | 2 stone, 3 brick | 4 iron, 4 coal | 30 steel |
| CoalYard | 0 | 1 | 2 | 1 wood, 1 brick | 2 coal | 10 heating |
| Press | 0 | 1 | 3 | 2 brick, 1 steel | 2 wood | 10 newspapers |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 90 | 80 | 10 |
| Stone | 51 | 48 | 3 |
| Grain | 11 | 10 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 11 | 10 | 1 |
| Wool | 8 | 6 | 2 |
| Iron | 16 | 8 | 8 |
| Brick | 64 | 52 | 12 |
| Clothes | 12 | 10 | 2 |
| Nitrate | 10 | 4 | 6 |
| Gunpowder | 20 | 0 | 20 |
| Furniture | 12 | 10 | 2 |
| Books | 12 | 10 | 2 |
| Coal | 16 | 10 | 6 |
| Steel | 60 | 41 | 19 |
| Heating | 10 | 10 | 0 |
| Newspapers | 10 | 10 | 0 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Coal | 1 | 12–36 tiles | 85–92 tiles (none by land on 1 of 6 maps) | 35–61 tiles (none by land on 2 of 6 maps) | 39–81 tiles |

## Atomic: 10 TowerBlock

- Each house holds 2 stone, 2 brick, 4 steel, 2 aluminum; of the Modern era's own: 2 aluminum.
- 10 of each good: grain, fish, meat, fruit, clothes, furniture, books, heating, newspapers, electricity, radios.
- Workers: 107 needed, 224 people, 117 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| BauxiteMine | 0 | 2 | 4 | 1 wood, 1 steel | nothing | 12 aluminum |
| PowerPlant | 0 | 1 | 4 | 3 brick, 2 steel | 2 coal | 16 electricity |
| RadioFactory | 0 | 1 | 4 | 2 brick, 1 steel | 1 steel, 1 electricity | 10 radios |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 90 | 72 | 18 |
| Stone | 51 | 48 | 3 |
| Grain | 11 | 10 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 11 | 10 | 1 |
| Wool | 8 | 6 | 2 |
| Iron | 16 | 8 | 8 |
| Brick | 64 | 47 | 17 |
| Clothes | 12 | 10 | 2 |
| Nitrate | 10 | 4 | 6 |
| Gunpowder | 20 | 0 | 20 |
| Furniture | 12 | 10 | 2 |
| Books | 12 | 10 | 2 |
| Coal | 16 | 12 | 4 |
| Steel | 60 | 47 | 13 |
| Heating | 10 | 10 | 0 |
| Newspapers | 10 | 10 | 0 |
| Electricity | 16 | 11 | 5 |
| Aluminum | 24 | 20 | 4 |
| Radios | 10 | 10 | 0 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Bauxite | 2 | 16–30 tiles | 127–131 tiles (none by land on 3 of 6 maps) | 49–65 tiles (none by land on 2 of 6 maps) | 43–86 tiles |
