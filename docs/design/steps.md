# What each era takes

Generated from `src/defs.rs` and the map generators: don't edit it. After
changing a cost, a producer, a house or a map, run

    VC_WRITE=1 cargo test --release steps_report

and `git diff docs/design/steps.md` shows what the change does to each step.
(A plain `cargo test` fails while this file is out of date.)

One player from an empty start, nothing torn down on the way, every deposit
found, no soldiers: the fewest new buildings for each step
(`econ::road_map`; the game's Eras screen shows the same from the player's
own town). Each step is its number of houses filled with every good they can use, some of
them of the houses' own era (`house_own_goods`), then upgraded.

| To reach | Houses | New buildings | Buildings in all | Workers needed | People | At work |
|---|---|--:|--:|--:|--:|--:|
| Medieval | 4 Cottage | 9 | 9 | 10 | 28 | 35% |
| Gunpowder | 6 Townhouse | 18 | 27 | 35 | 64 | 54% |
| Industrial | 8 Tenement | 12 | 39 | 52 | 116 | 44% |
| Modern | 10 Apartment | 13 | 52 | 75 | 184 | 40% |
| Atomic | 12 TowerBlock | 10 | 62 | 104 | 268 | 38% |

## Medieval: 4 Cottage

- Each house holds 2 wood, 1 stone.
- 4 of each good: grain, meat, fruit.
- Workers: 10 needed, 28 people, 18 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| Farm | 0 | 2 | 1 | 1 wood | nothing | 2 grain |
| LumberCamp | 0 | 2 | 1 | nothing | nothing | 8 wood |
| Quarry | 0 | 1 | 2 | 2 wood | nothing | 6 stone |
| HuntingLodge | 0 | 2 | 1 | 1 wood | nothing | 2 meat |
| Orchard | 0 | 2 | 1 | 1 wood | nothing | 2 fruit |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 18 | 16 | 2 |
| Stone | 7 | 4 | 3 |
| Grain | 5 | 4 | 1 |
| Meat | 4 | 4 | 0 |
| Fruit | 5 | 4 | 1 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Fertile | 2 | 8–12 tiles | 25–33 tiles | 23–33 tiles | 25–37 tiles |
| Forest | 2 | 11–12 tiles | 11–11 tiles | 11–11 tiles | 11–14 tiles |
| Stone | 1 | 10–13 tiles | 23–33 tiles | 22–37 tiles | 25–37 tiles |
| Game | 2 | 9–11 tiles | 25–30 tiles | 25–30 tiles | 23–33 tiles |

## Gunpowder: 6 Townhouse

- Each house holds 2 wood, 2 stone, 2 brick.
- 6 of each good: fish, meat, fruit, bread, clothes.
- Of those, of the Medieval era's own: bread, clothes (at least 2).
- Workers: 35 needed, 64 people, 29 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| FishingBoat | 0 | 2 | 1 | 1 wood | nothing | 3 fish |
| Quarry | 1 | 3 | 2 | 2 wood | nothing | 6 stone |
| Dock | 0 | 1 | 0 | 2 wood | nothing | nothing |
| HuntingLodge | 2 | 1 | 1 | 1 wood | nothing | 2 meat |
| Orchard | 2 | 1 | 1 | 1 wood | nothing | 2 fruit |
| SheepFarm | 0 | 1 | 1 | 1 wood | nothing | 4 wool |
| Brickworks | 0 | 3 | 2 | 2 stone | nothing | 6 brick |
| Bakery | 0 | 2 | 1 | 1 wood, 1 stone | 2 grain | 4 bread |
| Weaver | 0 | 2 | 1 | 2 wood | 2 wool | 4 clothes |
| Sawmill | 0 | 2 | 2 | 2 stone, 1 brick | nothing | 16 wood |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 50 | 39 | 11 |
| Stone | 25 | 24 | 1 |
| Grain | 5 | 4 | 1 |
| Fish | 6 | 6 | 0 |
| Meat | 6 | 6 | 0 |
| Fruit | 7 | 6 | 1 |
| Wool | 4 | 4 | 0 |
| Brick | 18 | 14 | 4 |
| Bread | 8 | 6 | 2 |
| Clothes | 8 | 6 | 2 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Fertile | 1 | 8–12 tiles | 25–33 tiles | 23–33 tiles | 25–37 tiles |
| Forest | 2 | 11–12 tiles | 11–11 tiles | 11–11 tiles | 11–14 tiles |
| Stone | 3 | 10–13 tiles | 23–33 tiles | 22–37 tiles | 25–37 tiles |
| Game | 1 | 9–11 tiles | 25–30 tiles | 25–30 tiles | 23–33 tiles |
| Clay | 3 | 11–25 tiles | 38–59 tiles | 23–38 tiles | 28–59 tiles |
| Hills | 1 | 17–24 tiles | 33–57 tiles | 22–50 tiles | 34–63 tiles |
| Fish | 2 | 19–20 tiles | 25–25 tiles | 8–29 tiles | 12–31 tiles |

## Industrial: 8 Tenement

- Each house holds 2 wood, 2 stone, 4 brick.
- 8 of each good: fish, meat, fruit, bread, clothes, furniture, books.
- Of those, of the Gunpowder era's own: furniture, books (at least 2).
- Workers: 52 needed, 116 people, 64 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| FishingBoat | 2 | 1 | 1 | 1 wood | nothing | 3 fish |
| HuntingLodge | 3 | 1 | 1 | 1 wood | nothing | 2 meat |
| Orchard | 3 | 1 | 1 | 1 wood | nothing | 2 fruit |
| Carpenter | 0 | 2 | 1 | 1 wood, 1 brick | 2 wood | 6 furniture |
| Printer | 0 | 2 | 1 | 1 stone, 2 brick | 2 wood | 6 books |
| Sawmill | 2 | 1 | 2 | 2 stone, 1 brick | nothing | 16 wood |
| Stoneworks | 0 | 2 | 2 | 3 wood | nothing | 14 stone |
| Kiln | 0 | 2 | 2 | 4 stone | nothing | 20 brick |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 66 | 62 | 4 |
| Stone | 53 | 40 | 13 |
| Grain | 5 | 4 | 1 |
| Fish | 9 | 8 | 1 |
| Meat | 8 | 8 | 0 |
| Fruit | 9 | 8 | 1 |
| Wool | 4 | 4 | 0 |
| Brick | 58 | 41 | 17 |
| Bread | 8 | 8 | 0 |
| Clothes | 8 | 8 | 0 |
| Furniture | 12 | 8 | 4 |
| Books | 12 | 8 | 4 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Fertile | 1 | 8–12 tiles | 25–33 tiles | 23–33 tiles | 25–37 tiles |
| Forest | 1 | 11–12 tiles | 11–11 tiles | 11–11 tiles | 11–14 tiles |
| Stone | 2 | 10–13 tiles | 23–33 tiles | 22–37 tiles | 25–37 tiles |
| Game | 1 | 9–11 tiles | 25–30 tiles | 25–30 tiles | 23–33 tiles |
| Clay | 2 | 11–25 tiles | 38–59 tiles | 23–38 tiles | 28–59 tiles |
| Fish | 1 | 19–20 tiles | 25–25 tiles | 8–29 tiles | 12–31 tiles |

## Modern: 10 Apartment

- Each house holds 1 wood, 2 stone, 3 brick, 2 steel.
- 10 of each good: fish, meat, fruit, bread, clothes, furniture, books, heating, newspapers.
- Of those, of the Industrial era's own: heating, newspapers (at least 2).
- Workers: 75 needed, 184 people, 109 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| FishingBoat | 3 | 1 | 1 | 1 wood | nothing | 3 fish |
| Farm | 2 | 1 | 1 | 1 wood | nothing | 2 grain |
| HuntingLodge | 4 | 1 | 1 | 1 wood | nothing | 2 meat |
| Orchard | 4 | 1 | 1 | 1 wood | nothing | 2 fruit |
| SheepFarm | 1 | 1 | 1 | 1 wood | nothing | 4 wool |
| IronMine | 0 | 1 | 2 | 2 wood | nothing | 8 iron |
| Bakery | 2 | 1 | 1 | 1 wood, 1 stone | 2 grain | 4 bread |
| Weaver | 2 | 1 | 1 | 2 wood | 2 wool | 4 clothes |
| CoalMine | 0 | 1 | 3 | 2 wood, 1 brick | nothing | 16 coal |
| SteelMill | 0 | 1 | 4 | 2 stone, 3 brick | 4 iron, 4 coal | 30 steel |
| CoalYard | 0 | 1 | 2 | 1 wood, 1 brick | 2 coal | 10 heating |
| Press | 0 | 1 | 3 | 2 brick, 1 steel | 2 wood | 10 newspapers |
| Sawmill | 3 | 1 | 2 | 2 stone, 1 brick | nothing | 16 wood |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 82 | 71 | 11 |
| Stone | 53 | 49 | 4 |
| Grain | 7 | 6 | 1 |
| Fish | 12 | 10 | 2 |
| Meat | 10 | 10 | 0 |
| Fruit | 11 | 10 | 1 |
| Wool | 8 | 6 | 2 |
| Iron | 8 | 4 | 4 |
| Brick | 58 | 47 | 11 |
| Bread | 12 | 10 | 2 |
| Clothes | 12 | 10 | 2 |
| Furniture | 12 | 10 | 2 |
| Books | 12 | 10 | 2 |
| Coal | 16 | 6 | 10 |
| Steel | 30 | 21 | 9 |
| Heating | 10 | 10 | 0 |
| Newspapers | 10 | 10 | 0 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Fertile | 1 | 8–12 tiles | 25–33 tiles | 23–33 tiles | 25–37 tiles |
| Forest | 1 | 11–12 tiles | 11–11 tiles | 11–11 tiles | 11–14 tiles |
| Game | 1 | 9–11 tiles | 25–30 tiles | 25–30 tiles | 23–33 tiles |
| Iron | 1 | 16–21 tiles | 33–60 tiles | 24–45 tiles | 30–52 tiles |
| Hills | 1 | 17–24 tiles | 33–57 tiles | 22–50 tiles | 34–63 tiles |
| Coal | 1 | 12–36 tiles | 85–92 tiles (none by land on 1 of 6 maps) | 35–61 tiles (none by land on 2 of 6 maps) | 39–81 tiles |
| Fish | 1 | 19–20 tiles | 25–25 tiles | 8–29 tiles | 12–31 tiles |

## Atomic: 12 TowerBlock

- Each house holds 2 stone, 2 brick, 3 steel, 1 aluminum.
- 12 of each good: fish, meat, fruit, bread, clothes, furniture, books, heating, newspapers, electricity, radios.
- Of those, of the Modern era's own: electricity, radios (at least 2).
- Workers: 104 needed, 268 people, 164 left over.

| Building | Had | New | Workers each | Holds | Takes | Makes |
|---|--:|--:|--:|---|---|---|
| HuntingLodge | 5 | 1 | 1 | 1 wood | nothing | 2 meat |
| Orchard | 5 | 1 | 1 | 1 wood | nothing | 2 fruit |
| SteelMill | 1 | 1 | 4 | 2 stone, 3 brick | 4 iron, 4 coal | 30 steel |
| CoalYard | 1 | 1 | 2 | 1 wood, 1 brick | 2 coal | 10 heating |
| Press | 1 | 1 | 3 | 2 brick, 1 steel | 2 wood | 10 newspapers |
| BauxiteMine | 0 | 1 | 4 | 1 wood, 1 steel | nothing | 12 aluminum |
| PowerPlant | 0 | 1 | 4 | 3 brick, 2 steel | 2 coal | 16 electricity |
| RadioFactory | 0 | 2 | 4 | 2 brick, 1 steel | 1 steel, 1 electricity | 10 radios |
| Stoneworks | 2 | 1 | 2 | 3 wood | nothing | 14 stone |

| Resource | Made | Held | Spare |
|---|--:|--:|--:|
| Wood | 82 | 70 | 12 |
| Stone | 67 | 55 | 12 |
| Grain | 7 | 6 | 1 |
| Fish | 12 | 12 | 0 |
| Meat | 12 | 12 | 0 |
| Fruit | 13 | 12 | 1 |
| Wool | 8 | 6 | 2 |
| Iron | 8 | 8 | 0 |
| Brick | 58 | 54 | 4 |
| Bread | 12 | 12 | 0 |
| Clothes | 12 | 12 | 0 |
| Furniture | 12 | 12 | 0 |
| Books | 12 | 12 | 0 |
| Coal | 16 | 14 | 2 |
| Steel | 60 | 45 | 15 |
| Heating | 20 | 12 | 8 |
| Newspapers | 20 | 12 | 8 |
| Electricity | 16 | 14 | 2 |
| Aluminum | 12 | 12 | 0 |
| Radios | 20 | 12 | 8 |

| Patch | New buildings by it | Nearest, Skirmish | Nearest, Frontier | Nearest, World | Nearest, Globe |
|---|--:|--:|--:|--:|--:|
| Fertile | 1 | 8–12 tiles | 25–33 tiles | 23–33 tiles | 25–37 tiles |
| Stone | 1 | 10–13 tiles | 23–33 tiles | 22–37 tiles | 25–37 tiles |
| Game | 1 | 9–11 tiles | 25–30 tiles | 25–30 tiles | 23–33 tiles |
| Bauxite | 1 | 16–30 tiles | 127–131 tiles (none by land on 3 of 6 maps) | 49–65 tiles (none by land on 2 of 6 maps) | 43–86 tiles |
