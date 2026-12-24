-- A made-up journal for the checks that need a long one: about 140 entries over
-- the last 14 months, invented from start to finish, written as the pipeline
-- would have left them so no model runs. For an empty journal that already has
-- its owner. look-back.cjs uses it, and other checks may.
--
--   psql -d <database> -v today=YYYY-MM-DD -f apps/app/e2e/look-back-seed.sql
--
-- `today` is the browser's own calendar day; every date counts back from it.
-- What is sure to be there, whatever the day:
--   - an entry today, and exactly 1 week, 1 month and 1 year before today
--   - typed, spoken, photographed and filmed entries (the last three have their
--     text but no media file behind them)
--   - entries of one line and of several paragraphs, one moment per paragraph
--   - five sheets: Mira, Tomas, Nadia (people), the allotment, Porto (places),
--     with a mention for every moment that names them
--   - seven moments with 8-number embeddings from "made-up-embedding-8". The one
--     two days ago (it starts "Said yes to two more things") has two close
--     echoes; the other four are close to nothing. To see them the server needs
--     AI_EMBEDDING=openai:made-up-embedding-8 and any stand-in key (see look-back.cjs).

\set ON_ERROR_STOP on
BEGIN;

-- `back` fixes how long before today an entry is; without one it takes its turn
-- between the oldest and yesterday. Labels are one per paragraph, split by "|".
CREATE TEMP TABLE written (n serial, back interval, kind text, labels text, body text, vec text) ON COMMIT DROP;

INSERT INTO written (kind, labels, body) VALUES
('text', 'moving in', $$The flat finally sounds like a flat and not an empty box. The rug did most of the work.$$),
('text', 'boxes', $$Four boxes left. I have stopped believing the one marked "kitchen, important" has anything important in it.$$),
('voice', 'the walk home|a decision about the desk', $$Walking back from the station the long way, past the bakery that is never open when I want it. Somebody was practising the trumpet with the window wide open, the same six notes, and by the third corner I was humming them.

I think I'm going to put the desk under the window after all. I keep saying the light will bother me, but what bothers me is looking at a wall.$$),
('text', 'Mira called', $$Mira called while I was cooking and we talked for an hour with the pan going cold. She is tired in a way she makes jokes about. I should go up there more.$$),
('photo', 'list on an envelope', $$Lightbulbs, the small ones. Ask Tomas about the drill. Post the forms. Something green for the windowsill that forgives neglect.$$),
('text', 'first week with Nadia', $$Nadia started on our team this week. She asks the question everyone else is stepping around, then waits. I wrote down two of them.$$),
('text', 'bread', $$Second loaf. Flat as a slipper, but it tasted right.$$),
('text', 'the allotment, first look|what Tomas said', $$Went with Tomas to see the allotment. It is mostly brambles and one heroic rhubarb plant. The man in the next plot told us three times that the soil is good, which made me worry about the soil.

Tomas says we should clear one corner properly instead of all of it badly. He is right, and he was very pleased about being right.$$),
('text', 'slept badly', $$Slept badly. Read forty pages of a book I didn't like instead of getting up and finding a better one.$$),
('voice', 'after the concert', $$Just out of the concert, my ears are still ringing a bit. The cellist broke a string halfway through and everyone sat there while she changed it, and nobody took out a phone. It was the best part. I'd like to learn an instrument badly, just for myself.$$),
('text', 'knee', $$Knee sore again after the hill. Two days off, no arguing.$$),
('text', 'the review at work|what I would do differently', $$Presented the plan and it went fine, which is a word I use when I don't want to look at something. They liked it. I rushed the part I was unsure of and hoped nobody would stop me there, and nobody did, and now I'm the only one who knows it is thin.

Next time I'd open with the thin part. Nadia does that: she puts the problem on the table first and then everyone is on her side of it.$$),
('text', 'soup', $$Made the lentil soup from memory. Forgot the lemon, remembered it at the last spoonful.$$),
('photo', 'page from the train', $$The fields are all one colour from here. A boy across the aisle is explaining chess to his grandfather, who I am fairly sure taught it to him.$$),
('text', 'weekend at Mira''s', $$Two days at Mira's. The baby has learned to clap and will do it for anyone, no standards at all. We ate toast for most meals. On the last night Mira fell asleep on the sofa mid-sentence and I washed up as quietly as I could, feeling useful in a way I hardly ever do at work.$$),
('text', 'quiet day', $$Nothing much. Rain, laundry, a long phone queue about the internet.$$),
('text', 'the neighbour''s cat', $$The neighbour's cat has decided the landing is hers. I step over her with apologies.$$),
('voice', 'brambles', $$At the allotment, I'm out of breath. We cleared about a door's width of brambles, and I have scratches up both arms, and I am absurdly happy. There's a frog. Tomas has named it, I won't repeat the name.$$),
('text', 'money', $$Went through three months of spending. Nothing terrible. Mostly lunches I don't remember eating.$$),
('text', 'cello, lesson one|why I waited', $$First cello lesson. My teacher is about seventy and has no patience for apologising. I made one good sound in forty minutes and we both noticed it.

I had been telling people I was too old to start. I think I was only afraid of being seen at the beginning of something.$$),
('text', 'desk', $$The desk is under the window. I was right and I have wasted weeks.$$),
('text', 'a short argument', $$Snapped at Tomas about the shed key. It wasn't about the shed key. Rang him back within the hour, which is an improvement on last year.$$),
('text', 'dentist', $$Dentist. No holes. Walked home feeling like an athlete.$$),
('photo', 'recipe from the back of the book', $$Grandmother's plum cake. 200 butter, 200 sugar, 4 eggs, flour "until it looks right". Plums cut side up. Do not open the oven because you are curious.$$),
('text', 'the plum cake', $$It looked right. I was curious and did not open the oven.$$),
('text', 'Nadia and the long lunch', $$Long lunch with Nadia. She left her last job without another one lined up, and told it as a funny story, and then said it was the most frightened she'd been. I hadn't asked. I'm glad she said it.$$),
('text', 'cold', $$A cold. Tea, blankets, the detective series with the bad wigs.$$),
('text', 'still a cold', $$Still ill. Finished the bad wigs.$$),
('voice', 'thinking about Porto', $$I keep looking at trains and flights to Porto. I don't really have a reason. I went once at twenty-two with no money and walked everywhere, and I'd like to see whether I liked the place or just being twenty-two.$$),
('text', 'booked', $$Booked Porto. Five nights, one small bag. Told nobody for a whole evening so it could be mine.$$),
('text', 'cello', $$Practised twenty minutes. The cat left the landing.$$),
('text', 'what I want from this year|smaller things', $$Trying to write down what I actually want, without it turning into a list for somebody else to approve. More mornings that start slowly. To finish the things I begin, or to stop them on purpose. To be in rooms where people make something with their hands.

Smaller: a proper lamp for reading. A second good pan. To learn the names of the trees on my street, there are only five kinds, it can't be that hard.$$),
('text', 'trees', $$Plane, lime, plane, plane, something with berries.$$),
('text', 'the lamp', $$Bought the lamp. The whole room is kinder.$$),
('text', 'a day that ran away', $$Seven meetings. I can remember four of them. Ate standing up twice.$$),
('photo', 'plan for the plot', $$Sketch: beans along the fence, potatoes where the brambles were, bench facing west. Tomas wants a pond. We have agreed on a bucket.$$),
('text', 'digging', $$Dug until dark at the allotment. Found a teaspoon, a marble, and half a plate with a blue rim.$$),
('text', 'letter from the landlord', $$Letter about the rent. It's going up, but less than I feared, and I'd already worked out the frightening version, so I felt almost rich.$$),
('voice', 'Mira going back to work', $$Mira's going back to work next month and she cried about it in the supermarket, next to the yoghurts. She told me it was very well lit. I said I'd take a Friday every other week, and I meant it, I've already asked.$$),
('text', 'first Friday', $$First Friday with the baby. We looked at buses for an hour. I have never been so tired from doing so little, and I'd do it again tomorrow.$$),
('text', 'run', $$Ran for twenty-five minutes and the knee said nothing.$$),
('text', 'packing', $$One small bag, as promised. Took out the second jumper. Put it back.$$),
('text', 'Porto, first night|the bridge', $$Arrived in Porto after dark. The room is at the top of five flights and has a window the size of a tray, and through it, the whole river. Ate sardines at a counter next to a man who corrected my order without looking up.

Walked over the bridge twice because once wasn't enough. I did like the place. It wasn't only being twenty-two.$$),
('photo', 'tiles', $$Blue tiles on the church by the market. One was put in upside down and nobody ever fixed it. Look for the bird with its feet in the air.$$),
('text', 'Porto, rain', $$Rain all day in Porto. Sat in a cafe with a pot of tea and wrote four postcards, one to myself, which felt silly until I'd posted it.$$),
('voice', 'on the hill', $$I'm up on the hill by the gardens and you can hear the whole city, there's a dog, there's bells, somebody's dropping crates. I've not thought about work since yesterday lunchtime. I only noticed because I just did.$$),
('text', 'last day', $$Last morning in Porto. Bought a tin of fish I'll never open because the tin is so handsome.$$),
('text', 'home again', $$Home. The flat smelled of someone else for about ten minutes, then of me.$$),
('text', 'the postcard', $$My own postcard arrived. "You were happy here, it was raining." Stuck it above the desk.$$),
('text', 'back at work', $$Two hundred and twelve emails. Eleven mattered.$$),
('text', 'beans', $$Beans are in. Tomas made labels in his best handwriting, which is terrible, so we'll be surprised anyway.$$),
('text', 'talk with Nadia about the new project|yes or no', $$Nadia asked whether I'd run the new project with her. I like the work and I like her. What I don't like is how fast I wanted to be asked.

Told her I'd answer by Thursday. I want to say yes because it's interesting and not because it's flattering, and I need a couple of days to tell those two apart.$$),
('text', 'yes', $$Said yes. It was mostly the interesting one.$$),
('text', 'bread again', $$The loaf rose. I took a photograph of it like a new parent.$$),
('voice', 'on the bus', $$On the bus. There's a woman teaching a little girl to whistle and the whole top deck is trying it now, very quietly. I still can't do it.$$),
('text', 'a hard phone call', $$Dad's results came back and they're all right. I'd been carrying it round for a fortnight without telling anyone, and when I put the phone down I had to sit on the stairs. Told Mira straight afterwards. She had been doing exactly the same thing.$$),
('text', 'after', $$Slept nine hours.$$),
('text', 'slugs', $$Slugs have eaten every label but one at the allotment. The beans they left alone.$$),
('text', 'book club, against my will', $$Went to the book club at the library because it was raining and I was outside it. Six people, one very good biscuit tin. They argued for half an hour about whether the narrator was lying. I haven't enjoyed an argument so much in ages, and I hadn't even read the book.$$),
('photo', 'notes from the talk', $$Repair is a kind of attention. Things that can be opened can be loved. Ask: who will fix this when I am bored of it?$$),
('text', 'fixed the radio', $$Fixed the kitchen radio with a paperclip. Told three people.$$),
('text', 'long day', $$Long one. The new project has a shape now, though it's the shape of a pear.$$),
('text', 'cello, the slow piece', $$Played the slow piece all the way through. Wrong in five places, but it was a piece, with a beginning and an end. My teacher said "again", which I'm learning is praise.$$),
('text', 'swim', $$Swam outdoors. Screamed politely.$$),
('text', 'Tomas has news', $$Tomas is getting married. He told me while tying up the beans, facing the fence, so I had to walk round to see his face. He wants me to say something at the dinner. I said yes at once and have been nervous ever since.$$),
('text', 'the speech', $$Three openings for the speech, all of them about me. Start again.$$),
('text', 'potatoes', $$First potatoes out of the ground. Eleven. Ate all of them with butter, standing in the kitchen.$$),
('voice', 'can''t sleep', $$It's ten to three and I can't sleep. Nothing's wrong. I keep going over the project budget and it's fine, I know it's fine. The fridge is humming a sort of B flat. I'm just going to say it out loud and put it down: it's fine, and I can look at it in the morning.$$),
('text', 'in the morning', $$It was fine.$$),
('text', 'the baby walks', $$Four steps between Mira and the washing machine. We all shouted and she sat down in shock.$$),
('text', 'a word I liked', $$New word from the crossword: "petrichor". Then it rained, as if to help.$$),
('text', 'Nadia disagrees|what I noticed', $$Nadia and I disagreed in front of everybody and it was completely all right. She thinks we should cut the second half of the plan and do the first half well. I defended the second half for ten minutes, mostly because I wrote it.

What I noticed was that my shoulders were up by my ears the whole time, and hers weren't. On the way home I decided she's right. I'll tell her tomorrow, in front of everybody too.$$),
('text', 'told her', $$Told her. She said "oh good" and carried on eating her apple.$$),
('video', 'the plot at its best', $$So this is the allotment, and this is, hang on, this is the bean wall, it's taller than me. That's the bucket. That's the pond, sorry. And that's Tomas pretending to work.$$),
('text', 'heat', $$Too hot to think. Lay on the floor with the cat, who has come in at last.$$),
('text', 'the cat has a name', $$Her name is Biscuit, says the neighbour. She has been coming when I call her Madam.$$),
('text', 'the wedding|what I said in the end', $$Tomas's wedding. A field, long tables, a band made up of cousins. It rained for exactly the length of the photographs. I danced with somebody's great-aunt, who led.

I threw the speech away and told them about the shed key: how he rang me back before I could ring him, and pretended he had only phoned about the weather. People laughed and then went quiet in the right place. He hugged me so hard my glasses came off.$$),
('text', 'the day after', $$Everything aches. Found confetti in the cello case, no idea how.$$),
('text', 'finances, better', $$Six months of savings in one place for the first time in my life. Told nobody. Telling this.$$),
('text', 'library', $$Went to the book club again, on purpose. Had read the book. Hated it. Best one yet.$$),
('photo', 'shopping list and a thought', $$Oats, rice, washing powder, plums if they look good. And: the thing I miss about being a child is being bored in company.$$),
('voice', 'after a hard week', $$Right, end of the week. The launch slipped and I had to tell them, and I practised being calm about it so much that I came across as not caring, I think. Nadia said so, kindly. I do care. I'd rather somebody saw that than thought I had it all in hand. So on Monday I'm going to say that, or something like it.$$),
('text', 'Monday', $$Said it, more or less. Nobody fell off a chair.$$),
('text', 'plums', $$They looked good. Plum cake, two of them, one for the neighbour with the cat.$$),
('text', 'running, properly', $$Five kilometres without stopping. The last one was mostly swearing.$$),
('text', 'Dad and the shelves', $$Dad came down and we put up shelves. He measures three times and I measure once, and between us it comes out about right. He asked about the cello and I played him the slow piece, and he listened with his cap in his hands as though he was in church.$$),
('text', 'shelves', $$The shelves are holding. I check every time I pass.$$),
('text', 'a small disappointment', $$Didn't get the place on the course. I minded more than I'd have guessed, so that's something to know.$$),
('text', 'seeds', $$Saved bean seeds in envelopes. Wrote the date on them so next year's me will trust this year's me.$$),
('voice', 'talking about the course', $$I've been thinking about why I minded about the course. It isn't the course. It's that I'd already told myself a story where I was the sort of person who did it, and now I've got to be the sort of person who asks what else there is. Which might be better, actually. Could be better.$$),
('text', 'market', $$Bought too many pears. Everyone is getting a pear.$$),
('text', 'Mira''s birthday', $$Mira's birthday. I made the soup, with the lemon this time. After dinner she read us her diary from when she was eleven, which is mostly about how annoying I was, with diagrams.$$),
('text', 'pottery, once', $$Tried a pottery evening. Made an ashtray, though it was meant to be a bowl and nobody I know smokes.$$),
('text', 'launch|after everyone left', $$We launched. A few things broke and we fixed them in the order they shouted. Somebody brought a cake with the wrong name on it and we ate that as well.

After everyone left I sat with Nadia in the dark office and we didn't say much. She said, "That was a good one." I want to remember that it felt quiet and not loud. I'd always imagined it loud.$$),
('text', 'the day after the launch', $$Did nothing, on purpose and with skill.$$),
('photo', 'page from the notebook', $$Things that worked: saying the thin part first. Two short meetings and not one long one. Walking to the far coffee place. Things that did not: Fridays.$$),
('text', 'closing up the plot', $$Put the allotment to bed. Straw over the beds, tools oiled, the bucket turned over so the frog has somewhere to go. We drank tea from the flask on the bench and it was the first time we'd actually sat on it.$$),
('text', 'the marble', $$Found the marble from the digging in my coat pocket. It lives by the lamp now.$$),
('text', 'cello, a duet', $$Played a duet with my teacher. She slowed down for me without saying so.$$),
('text', 'bus stop', $$Shared an umbrella with a stranger for eleven minutes. We talked about soup.$$),
('voice', 'the long walk', $$I'm about two hours in, I've come out by the reservoir. I wanted to think about whether to stay in the flat another year and I haven't thought about it at all, I've mostly looked at ducks. But I noticed when I pictured leaving I thought about the window first. So I think that's a yes. I think I'm staying.$$),
('text', 'staying', $$Signed for another year. Celebrated by finally opening the box marked "kitchen, important". Candles and a whisk.$$),
('text', 'sleep', $$Bed by ten. Woke up before the alarm and didn't resent it.$$),
('text', 'Tomas, back from his travels', $$Tomas is back, brown as a loaf, with forty photographs of the same goat. He's already drawn up a plan for the pond. An actual pond.$$),
('text', 'little things', $$Good pan. Good light. The baby said my name, or "bus".$$),
('text', 'thinking about Porto again', $$Mira wants to come to Porto in the new year, if we can find someone for the baby. I looked up the room with the window like a tray and it's still there.$$),
('text', 'a slow meeting', $$Slow meeting. Drew the frog from memory in the margin. Nadia added a hat.$$),
('text', 'mending', $$Mended the elbow of the green jumper. You can see exactly where, and I like it better.$$),
('photo', 'recipe, corrected', $$Lentil soup. LEMON. Underlined twice. Also a bay leaf, take it out again.$$),
('text', 'cold hands', $$Forgot my gloves. Walked home with a baked potato in each pocket, highly recommended.$$),
('text', 'what the cello teacher said', $$My teacher told me she still gets nervous before anyone hears her play. Fifty years of it. She said the nerves are only the part of you that wants it to be good, so give them a chair and carry on. I've been thinking about that chair all day.$$),
('text', 'tidying', $$Threw out nine pens that don't work. Kept one, out of loyalty.$$),
('voice', 'on the way to Mira''s', $$On the train up to Mira's. I've got the plum cake on my knees and everybody in the carriage can smell it, I've made two friends already. I was going to work on the way and I'm not going to. I'm going to look out of the window.$$),
('text', 'at Mira''s', $$The baby runs now. Everything below one metre has moved to above one metre.$$),
('text', 'a good conversation', $$Stayed up late with Mira talking about Mum. We remember completely different holidays. Hers had more wasps. I hadn't known that she kept the blue scarf, and she hadn't known I'd been looking for it, and she just went upstairs and got it and put it in my bag.$$),
('text', 'the scarf', $$Wore the scarf. Didn't tell anyone why.$$),
('text', 'end of the month', $$Paid everything, watered everything, answered nearly everything.$$),
('text', 'a plan with Nadia', $$Nadia wants to try four-day weeks for the team after the holidays. We wrote one page about it over noodles. I expect a no and I'd like to be wrong.$$),
('text', 'not a no', $$It wasn't a no.$$),
('text', 'a borrowed book', $$Finished the book Nadia lent me. She has underlined all the same lines I would have, which is either friendship or a very obvious book.$$),
('text', 'the lift', $$The lift is broken again. Met four neighbours on the stairs, more than in the whole year before.$$),
('voice', 'an idea for the bench', $$Quick one before I forget. The bench at the allotment, we could put the names on the underside, so you'd only know they were there if you'd turned it over. Tomas, me, the frog.$$),
('text', 'scales', $$Scales, scales, scales. The cat sat through all of it, so she may be deaf.$$),
('text', 'lost and found', $$Lost my keys for an hour. They were in the fridge with the pears.$$),
('photo', 'note under the door', $$"Thank you for the cake. Madam says thank you as well." Drawing of a cat, not a flattering one.$$),
('text', 'a proper Sunday', $$Papers, a roast for one, an hour of Dad on the phone describing a gate.$$),
('text', 'before the holidays', $$Cleared the desk down to the wood. Left one note on it for myself: start with the thin part.$$),
('text', 'wrapping', $$Wrapped everything badly and with a great deal of tape. The baby's present is mostly the box.$$);

-- The days this screen remembers, today, and the moments with embeddings.
INSERT INTO written (back, kind, labels, body, vec) VALUES
('1 year', 'voice', 'snow on the way home|a promise about the allotment', $$It's trying to snow and not quite managing. I walked home through the park because the lights were on in the bandstand and somebody had left a pair of child's mittens on the railing, one on each spike, waving.

I promised Tomas we'd have something growing at the allotment by this time next year, even if it's only the rhubarb. Saying it here so there's a record.$$, NULL),
('1 year', 'text', 'before bed', $$Hot milk, two chapters, window open a crack. A good ordinary day.$$, NULL),
('1 month', 'text', 'an evening in', $$Cooked for one and set the table anyway. Played the slow piece twice, once for the cat. Nadia sent a photograph of the hat she drew on the frog, framed.$$, NULL),
('1 week', 'photo', 'card from Tomas', $$A card from Tomas, a drawing of the pond with everything labelled: frog, other frog, bench, you being right about the bench. Pinned it above the desk next to the Porto postcard.$$, NULL),
('0 days', 'text', 'this morning', $$Up before the street. Coffee, the lamp, the marble catching the light. Want to ring Mira and book the trip before I talk myself out of it.$$, NULL),
('2 days', 'text', 'saying yes too quickly|the radio', $$Said yes to two more things this week before I'd even looked at the calendar. I heard myself do it. I want one empty evening more than I want to be useful, and I still can't say so out loud.

The kitchen radio has given up again. The paperclip did well.$$, '[1,0,0,0,0,0,0,0]'),
('128 days', 'voice', 'agreeing to the street party', $$I've gone and agreed to organise the street party. Nobody pushed me, there was just a silence and I filled it with a yes. I do this. I need to learn to let a silence sit there until someone else gets uncomfortable.$$, '[0.95,0.31,0,0,0,0,0,0]'),
('402 days', 'text', 'three evenings out', $$Three evenings out in a row, none of which I chose. I say yes because it's quicker than explaining, and then I'm cross with people who only asked. An empty square in the calendar is not a gap that needs filling.$$, '[0.88,0.2,0.43,0,0,0,0,0]'),
('45 days', 'text', 'the swimming pool', $$The outdoor pool closes for repairs next week, so I went twice in one day. The lifeguard says the water is warmer than the air now, and that this is not a selling point.$$, '[0,0,0,1,0,0,0,0]'),
('210 days', 'photo', 'timetable for the ferry', $$Copied from the board: ferries at 9.40, 11.15 and 2.30, no boat on Tuesdays. Bring change, the machine is broken and so is the man's patience.$$, '[0,0,0,0,1,0,0,0]'),
('300 days', 'text', 'choosing paint', $$Seven kinds of white on the wall in little squares. Tomas says they're all the same. By lamplight the third one is clearly pink and I won't be talked out of it.$$, '[0,0,0,0,0,1,0,0]'),
('90 days', 'text', 'the museum of clocks', $$Went to the museum of clocks with Mira. None of them agree. At noon they go off one after another for four whole minutes, and the guard mouths along.$$, '[0,0,0,0,0,0,1,0]');

-- Entries in date order, so later ids are later days. The spread is uneven on
-- purpose: some days hold two, and some weeks hold nothing for days.
CREATE TEMP TABLE placed ON COMMIT DROP AS
  WITH turns AS (SELECT n, row_number() OVER (ORDER BY n) AS turn, count(*) OVER () AS turns FROM written WHERE back IS NULL),
  dated AS (
    SELECT w.*, CASE WHEN w.back IS NOT NULL THEN (:'today'::date - w.back)::date
                     ELSE :'today'::date - greatest(1, 424 - ((t.turn - 1) * 423 / (t.turns - 1)) + (t.turn * t.turn * 7 % 6) - 3)::int END AS day
    FROM written w LEFT JOIN turns t USING (n)
  )
  SELECT row_number() OVER (ORDER BY day, n) AS id, dated.*,
         day + make_interval(hours => 7 + (n * 5) % 15, mins => (n * 17) % 60) AS at
  FROM dated;
-- Nothing today is later than the hour the check runs at.
UPDATE placed SET at = least(at, now() AT TIME ZONE 'UTC') WHERE day = :'today'::date;

INSERT INTO entries (id, kind, origin, occurred_on, occurred_at, status, preview, processed_at, created_at, updated_at)
  SELECT id, kind, 'live', day, at, 'ready',
         CASE WHEN length(body) <= 320 THEN regexp_replace(body, '\s+', ' ', 'g')
              ELSE regexp_replace(left(regexp_replace(body, '\s+', ' ', 'g'), 318), ' \S*$', '') || '...' END, at, at, at FROM placed;
INSERT INTO assets (id, entry_id, kind, body, duration_ms, captured_at, status, created_at, updated_at)
  SELECT id, id, CASE kind WHEN 'voice' THEN 'audio' WHEN 'photo' THEN 'image' ELSE kind END,
         CASE kind WHEN 'text' THEN body END, CASE WHEN kind IN ('voice', 'video') THEN length(body) * 68 END, at, 'transcribed', at, at FROM placed;
INSERT INTO transcripts (id, entry_id, asset_id, version, source, text, language, created_at)
  SELECT id, id, id, 1, CASE kind WHEN 'text' THEN 'typed' ELSE 'machine' END, body, 'en', at FROM placed;

-- One moment per paragraph, sitting exactly where its text is.
INSERT INTO moments (entry_id, asset_id, transcript_id, position, start_char, end_char, text, label, embedding, embedding_model, created_at, updated_at)
  SELECT id, id, id, part - 1, start_char, start_char + length(passage), passage, split_part(labels, '|', part::int),
         CASE part WHEN 1 THEN vec::vector END, CASE WHEN part = 1 AND vec IS NOT NULL THEN 'made-up-embedding-8' END, at, at
  FROM (
    SELECT placed.*, passage, part,
           coalesce(sum(length(passage) + 2) OVER (PARTITION BY id ORDER BY part ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS start_char
    FROM placed CROSS JOIN LATERAL regexp_split_to_table(body, E'\n\n') WITH ORDINALITY AS parts (passage, part)
  ) split
  ORDER BY id, part;

INSERT INTO entities (id, kind, name, aliases, relation, summary) VALUES
  (1, 'person', 'Mira', '["my sister"]', 'sister', 'Your sister, up north with the baby. You take a Friday every other week, and the two of you are thinking about a trip.'),
  (2, 'person', 'Tomas', '[]', 'friend', 'Your friend from the allotment. Newly married, and set on having a pond.'),
  (3, 'person', 'Nadia', '[]', 'colleague', 'You run the project together. She puts the problem on the table first.'),
  (4, 'place', 'The allotment', '["the plot"]', NULL, 'Cleared from brambles with Tomas. Beans, potatoes, a bench facing west and a frog.'),
  (5, 'place', 'Porto', '[]', NULL, 'Five nights in a room above the river. You want to go back.');

-- A mention wherever a moment names one of them, quoting the sentence it is in.
INSERT INTO mentions (entity_id, moment_id, entry_id, surface, quote, start_char, end_char, created_at)
  SELECT named.id, m.id, m.entry_id, named.surface,
         trim(substring(m.text FROM '[^.!?]*\m' || named.surface || '\M[^.!?]*[.!?]?')),
         strpos(m.text, named.surface) - 1, strpos(m.text, named.surface) - 1 + length(named.surface), m.created_at
  FROM moments m JOIN (VALUES (1, 'Mira'), (2, 'Tomas'), (3, 'Nadia'), (4, 'the allotment'), (5, 'Porto')) AS named (id, surface)
    ON m.text ~ ('\m' || named.surface || '\M');
UPDATE entities en SET mention_count = s.mentions, entry_count = s.entries, first_seen_on = s.first, last_seen_on = s.last
  FROM (SELECT m.entity_id, count(*) AS mentions, count(DISTINCT m.entry_id) AS entries, min(e.occurred_on) AS first, max(e.occurred_on) AS last
        FROM mentions m JOIN entries e ON e.id = m.entry_id GROUP BY m.entity_id) s
  WHERE s.entity_id = en.id;

-- Explicit ids were used above, so move each sequence past them.
SELECT setval(pg_get_serial_sequence('entries', 'id'), (SELECT max(id) FROM entries));
SELECT setval(pg_get_serial_sequence('assets', 'id'), (SELECT max(id) FROM assets));
SELECT setval(pg_get_serial_sequence('transcripts', 'id'), (SELECT max(id) FROM transcripts));
SELECT setval(pg_get_serial_sequence('entities', 'id'), (SELECT max(id) FROM entities));

COMMIT;
